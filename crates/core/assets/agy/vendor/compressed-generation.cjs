'use strict';

const { Readable } = require('node:stream');
const { finished } = require('node:stream/promises');
const { constants: zlibConstants, createBrotliDecompress, createGunzip, createInflate } = require('node:zlib');
const { modelOf } = require('./cloud-inventory.cjs');
const { createGenerationBuffer, readGenerationBody, scanGenerationBody } = require('./generation-body.cjs');
const { bodyTooLargeError } = require('./http-body.cjs');

const MAX_COMPRESSED_GENERATION_BODY = 2 * 1024 * 1024 * 1024;
const MAX_EXPANSION_RATIO = 128;

const decoders = new Map([
  ['gzip', createGunzip], ['x-gzip', createGunzip], ['deflate', createInflate], ['br', createBrotliDecompress],
]);
const brotliFormatErrors = new Set(Object.entries(zlibConstants)
  .filter(([name]) => name.startsWith('BROTLI_DECODER_ERROR_FORMAT_'))
  .map(([, code]) => code));

function invalidCompressedData(error, encoding) {
  return error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR' || error.code === 'Z_NEED_DICT' ||
    (encoding === 'br' && error.code?.startsWith('ERR__ERROR_FORMAT_') && brotliFormatErrors.has(error.errno));
}

function invalidCompressedGeneration() {
  return Object.assign(new Error('Could not identify the model in the compressed generation request'), {
    code: 'INVALID_COMPRESSED_GENERATION',
  });
}

async function verifyModel(payload, model) {
  const body = payload.kind === 'file' ? await payload.readBuffer() : payload.body;
  try {
    if (modelOf(JSON.parse(body.toString('utf8'))) === model) return;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw invalidCompressedGeneration();
}

function decodeStream(source, createDecoder) {
  const decoder = createDecoder();
  source.on('error', error => { if (!decoder.readableEnded) decoder.destroy(error); });
  return source.pipe(decoder);
}

async function recoverExternalBody(original, createDecoder, options) {
  const source = original.kind === 'file' ? original.createReadStream() : Readable.from([original.body]);
  const decoder = decodeStream(source, createDecoder);
  try {
    return await readGenerationBody(decoder, { ...options, hardLimit: options.externalLimit });
  } finally {
    source.destroy();
    decoder.destroy();
  }
}

async function readCompressedGeneration(request, encoding, options) {
  const createDecoder = decoders.get(encoding);
  if (!createDecoder) throw Object.assign(new Error('Unsupported generation request content encoding'), {
    code: 'UNSUPPORTED_GENERATION_ENCODING',
  });
  const { external, externalLimit, memoryLimit, spoolDir, sampleLimit, nativeLimit = MAX_COMPRESSED_GENERATION_BODY } = options;
  const inspectLimit = Math.min(sampleLimit, externalLimit);
  const declared = Number(request.headers['content-length']);
  if (declared > nativeLimit) throw bodyTooLargeError();
  const wire = createGenerationBuffer({ memoryLimit, spoolDir, declared, limit: nativeLimit });
  let stopped = false;
  let writing;
  const source = Readable.from((async function* capture() {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      if (stopped) return;
      writing = wire.append(chunk);
      await writing;
      writing = undefined;
      yield chunk;
    }
    if (!request.complete) throw Object.assign(new Error('Request aborted'), { code: 'REQUEST_ABORTED' });
  })());
  const captured = finished(source, { cleanup: true });
  // Capture and decoding can fail independently. Observe the capture failure immediately.
  void captured.catch(() => {});
  const decoder = decodeStream(source, createDecoder);

  let decoded = createGenerationBuffer({ memoryLimit, spoolDir, limit: externalLimit });
  let keepWire = false;
  try {
    const result = await scanGenerationBody(decoder, {
      external, externalLimit,
      // Allow the normal external budget first, then bound extra expansion by the bytes actually received.
      sizeLimit: () => Math.min(nativeLimit, externalLimit + wire.size * MAX_EXPANSION_RATIO),
      async onChunk(chunk, size, candidate) {
        if (!decoded) return;
        if (size > externalLimit || (size > inspectLimit && candidate && !external.matches(candidate))) {
          const buffered = decoded;
          decoded = undefined;
          await buffered.close();
          return;
        }
        await decoded.append(chunk);
      },
    });
    // Decoders can report EOF before the upload ends when bytes follow the compressed stream.
    source.unpipe(decoder);
    source.resume();
    await captured;
    const { model, valid, overflowed, size } = result;
    if (!valid || overflowed || !model) throw invalidCompressedGeneration();
    const isExternal = external.matches(model);
    if (isExternal && wire.size > externalLimit) throw bodyTooLargeError();
    if (decoder.bytesWritten !== wire.size) throw invalidCompressedGeneration();
    if (isExternal) {
      if (!decoded) {
        // JSON's last duplicate model field can override the initial selection.
        return await recoverExternalBody(wire.finish(), createDecoder, options);
      }
      const payload = decoded.finish();
      decoded = undefined;
      return { ...payload, ...result };
    }
    if (size <= inspectLimit) await verifyModel(decoded.finish(), model);
    const original = wire.finish();
    keepWire = true;
    return { ...original, model, valid, overflowed, compressed: true };
  } catch (error) {
    if (invalidCompressedData(error, encoding)) throw invalidCompressedGeneration();
    throw error;
  } finally {
    stopped = true;
    source.destroy();
    decoder.destroy();
    await writing?.catch(() => {});
    if (!keepWire) await wire.close();
    await decoded?.close();
  }
}

module.exports = { MAX_COMPRESSED_GENERATION_BODY, readCompressedGeneration };
