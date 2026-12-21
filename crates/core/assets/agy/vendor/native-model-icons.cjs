'use strict';

// Authentic 24x24 inline SVG icons for common AI model providers in the 2.38+ model picker.
// Brand marks are copied verbatim from @lobehub/icons-static-svg@1.107.0 (MIT) plus OpenAI's
// canonical Blossom path, with monochrome marks given explicit light/dark fills because
// `<img src="data:image/svg+xml;...">` does not inherit CSS `currentColor`.

// Canonical OpenAI Blossom mark (24x24 viewBox, single solid fill path).
const OPENAI_BLOSSOM_PATH =
  'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9' +
  'A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966' +
  ' 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24' +
  'a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729z' +
  'm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813' +
  'v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944z' +
  'm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0' +
  'l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464z' +
  'M2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543' +
  '-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872z' +
  'm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913' +
  'a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667z' +
  'm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974' +
  'a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66z' +
  'M8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537' +
  'l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813z' +
  'm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z';

function svgDataUri(body) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

function dualIcon(lightBody, darkBody) {
  return Object.freeze({ uri: svgDataUri(lightBody), darkUri: svgDataUri(darkBody) });
}

function monoIcon(pathD, extraAttrs = '') {
  const attrs = extraAttrs ? ` ${extraAttrs}` : '';
  return dualIcon(
    `<path fill="#18181B"${attrs} d="${pathD}"/>`,
    `<path fill="#F4F4F5"${attrs} d="${pathD}"/>`,
  );
}

function brandIcon(body) {
  const uri = svgDataUri(body);
  return Object.freeze({ uri, darkUri: uri });
}

const PROVIDER_ICONS = Object.freeze({
  openai: monoIcon(OPENAI_BLOSSOM_PATH),
  // @lobehub/icons-static-svg@1.107.0 icons/claude-color.svg
  claude: brandIcon(
    '<path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fill-rule="nonzero"/>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/gemini-color.svg
  gemini: brandIcon(
    '<path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="#3186FF"></path>' +
    '<path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="url(#lobe-icons-gemini-0-_R_0_)"></path>' +
    '<path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="url(#lobe-icons-gemini-1-_R_0_)"></path>' +
    '<path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="url(#lobe-icons-gemini-2-_R_0_)"></path>' +
    '<defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-gemini-0-_R_0_" x1="7" x2="11" y1="15.5" y2="12"><stop stop-color="#08B962"></stop><stop offset="1" stop-color="#08B962" stop-opacity="0"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-gemini-1-_R_0_" x1="8" x2="11.5" y1="5.5" y2="11"><stop stop-color="#F94543"></stop><stop offset="1" stop-color="#F94543" stop-opacity="0"></stop></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-gemini-2-_R_0_" x1="3.5" x2="17.5" y1="13.5" y2="12"><stop stop-color="#FABC12"></stop><stop offset=".46" stop-color="#FABC12" stop-opacity="0"></stop></linearGradient></defs>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/deepseek-color.svg
  deepseek: brandIcon(
    '<path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" fill="#4D6BFE"/>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/grok.svg
  grok: monoIcon(
    'M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815',
    'fill-rule="evenodd"',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/qwen-color.svg (official Qwen Blue, white in dark mode)
  qwen: dualIcon(
    '<path d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z" fill="#082DFF"></path>',
    '<path d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z" fill="#F4F4F5"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/zai.svg
  zai: monoIcon(
    'M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z',
    'fill-rule="evenodd"',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/kimi-color.svg
  kimi: dualIcon(
    '<path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" fill="#1783FF"></path><path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" fill="#18181B"></path>',
    '<path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" fill="#1783FF"></path><path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" fill="#F4F4F5"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/minimax-color.svg
  minimax: brandIcon(
    '<defs><linearGradient id="lobe-icons-minimax-_R_0_" x1="0%" x2="100.182%" y1="50.057%" y2="50.057%"><stop offset="0%" stop-color="#E2167E"></stop><stop offset="100%" stop-color="#FE603C"></stop></linearGradient></defs><path d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" fill="url(#lobe-icons-minimax-_R_0_)" fill-rule="nonzero"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/doubao-color.svg
  doubao: brandIcon(
    '<path d="M5.31 15.756c.172-3.75 1.883-5.999 2.549-6.739-3.26 2.058-5.425 5.658-6.358 8.308v1.12C1.501 21.513 4.226 24 7.59 24a6.59 6.59 0 002.2-.375c.353-.12.7-.248 1.039-.378.913-.899 1.65-1.91 2.243-2.992-4.877 2.431-7.974.072-7.763-4.5l.002.001z" fill="#1E37FC"></path><path d="M22.57 10.283c-1.212-.901-4.109-2.404-7.397-2.8.295 3.792.093 8.766-2.1 12.773a12.782 12.782 0 01-2.244 2.992c3.764-1.448 6.746-3.457 8.596-5.219 2.82-2.683 3.353-5.178 3.361-6.66a2.737 2.737 0 00-.216-1.084v-.002z" fill="#37E1BE"></path><path d="M14.303 1.867C12.955.7 11.248 0 9.39 0 7.532 0 5.883.677 4.545 1.807 2.791 3.29 1.627 5.557 1.5 8.125v9.201c.932-2.65 3.097-6.25 6.357-8.307.5-.318 1.025-.595 1.569-.829 1.883-.801 3.878-.932 5.746-.706-.222-2.83-.718-5.002-.87-5.617h.001z" fill="#A569FF"></path><path d="M17.305 4.961a199.47 199.47 0 01-1.08-1.094c-.202-.213-.398-.419-.586-.622l-1.333-1.378c.151.615.648 2.786.869 5.617 3.288.395 6.185 1.898 7.396 2.8-1.306-1.275-3.475-3.487-5.266-5.323z" fill="#1E37FC"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/meta.svg (official Meta Blue)
  meta: brandIcon(
    '<path d="M6.897 4c1.915 0 3.516.932 5.43 3.376l.282-.373c.19-.246.383-.484.58-.71l.313-.35C14.588 4.788 15.792 4 17.225 4c1.273 0 2.469.557 3.491 1.516l.218.213c1.73 1.765 2.917 4.71 3.053 8.026l.011.392.002.25c0 1.501-.28 2.759-.818 3.7l-.14.23-.108.153c-.301.42-.664.758-1.086 1.009l-.265.142-.087.04a3.493 3.493 0 01-.302.118 4.117 4.117 0 01-1.33.208c-.524 0-.996-.067-1.438-.215-.614-.204-1.163-.56-1.726-1.116l-.227-.235c-.753-.812-1.534-1.976-2.493-3.586l-1.43-2.41-.544-.895-1.766 3.13-.343.592C7.597 19.156 6.227 20 4.356 20c-1.21 0-2.205-.42-2.936-1.182l-.168-.184c-.484-.573-.837-1.311-1.043-2.189l-.067-.32a8.69 8.69 0 01-.136-1.288L0 14.468c.002-.745.06-1.49.174-2.23l.1-.573c.298-1.53.828-2.958 1.536-4.157l.209-.34c1.177-1.83 2.789-3.053 4.615-3.16L6.897 4zm-.033 2.615l-.201.01c-.83.083-1.606.673-2.252 1.577l-.138.199-.01.018c-.67 1.017-1.185 2.378-1.456 3.845l-.004.022a12.591 12.591 0 00-.207 2.254l.002.188c.004.18.017.36.04.54l.043.291c.092.503.257.908.486 1.208l.117.137c.303.323.698.492 1.17.492 1.1 0 1.796-.676 3.696-3.641l2.175-3.4.454-.701-.139-.198C9.11 7.3 8.084 6.616 6.864 6.616zm10.196-.552l-.176.007c-.635.048-1.223.359-1.82.933l-.196.198c-.439.462-.887 1.064-1.367 1.807l.266.398c.18.274.362.56.55.858l.293.475 1.396 2.335.695 1.114c.583.926 1.03 1.6 1.408 2.082l.213.262c.282.326.529.54.777.673l.102.05c.227.1.457.138.718.138.176.002.35-.023.518-.073.338-.104.61-.32.813-.637l.095-.163.077-.162c.194-.459.29-1.06.29-1.785l-.006-.449c-.08-2.871-.938-5.372-2.2-6.798l-.176-.189c-.67-.683-1.444-1.074-2.27-1.074z" fill="#0082FB" fill-rule="evenodd"/>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/mistral-color.svg
  mistral: brandIcon(
    '<path d="M3.428 3.4h3.429v3.428H3.428V3.4zm13.714 0h3.43v3.428h-3.43V3.4z" fill="gold"></path><path d="M3.428 6.828h6.857v3.429H3.429V6.828zm10.286 0h6.857v3.429h-6.857V6.828z" fill="#FFAF00"></path><path d="M3.428 10.258h17.144v3.428H3.428v-3.428z" fill="#FF8205"></path><path d="M3.428 13.686h3.429v3.428H3.428v-3.428zm6.858 0h3.429v3.428h-3.429v-3.428zm6.856 0h3.43v3.428h-3.43v-3.428z" fill="#FA500F"></path><path d="M0 17.114h10.286v3.429H0v-3.429zm13.714 0H24v3.429H13.714v-3.429z" fill="#E10500"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/cohere-color.svg
  cohere: brandIcon(
    '<path clip-rule="evenodd" d="M8.128 14.099c.592 0 1.77-.033 3.398-.703 1.897-.781 5.672-2.2 8.395-3.656 1.905-1.018 2.74-2.366 2.74-4.18A4.56 4.56 0 0018.1 1H7.549A6.55 6.55 0 001 7.55c0 3.617 2.745 6.549 7.128 6.549z" fill="#39594D" fill-rule="evenodd"></path><path clip-rule="evenodd" d="M9.912 18.61a4.387 4.387 0 012.705-4.052l3.323-1.38c3.361-1.394 7.06 1.076 7.06 4.715a5.104 5.104 0 01-5.105 5.104l-3.597-.001a4.386 4.386 0 01-4.386-4.387z" fill="#D18EE2" fill-rule="evenodd"></path><path d="M4.776 14.962A3.775 3.775 0 001 18.738v.489a3.776 3.776 0 007.551 0v-.49a3.775 3.775 0 00-3.775-3.775z" fill="#FF7759"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/perplexity-color.svg
  perplexity: brandIcon(
    '<path d="M19.785 0v7.272H22.5V17.62h-2.935V24l-7.037-6.194v6.145h-1.091v-6.152L4.392 24v-6.465H1.5V7.188h2.884V0l7.053 6.494V.19h1.09v6.49L19.786 0zm-7.257 9.044v7.319l5.946 5.234V14.44l-5.946-5.397zm-1.099-.08l-5.946 5.398v7.235l5.946-5.234V8.965zm8.136 7.58h1.844V8.349H13.46l6.105 5.54v2.655zm-8.982-8.28H2.59v8.195h1.8v-2.576l6.192-5.62zM5.475 2.476v4.71h5.115l-5.115-4.71zm13.219 0l-5.115 4.71h5.115v-4.71z" fill="#22B8CD" fill-rule="nonzero"></path>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/stepfun-color.svg
  stepfun: brandIcon(
    '<path d="M22.012 0h1.032v.927H24v.968h-.956V3.78h-1.032V1.896h-1.878v-.97h1.878V0zM2.6 12.371V1.87h.969v10.502h-.97zm10.423.66h10.95v.918h-6.208v9.579h-4.742V13.03zM5.629 3.333v12.356H0v4.51h10.386V8L20.859 8l-.003-4.668-15.227.001z" fill="url(#lobe-icons-stepfun-_R_0_)" fill-rule="evenodd"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-stepfun-_R_0_" x1="1.646" x2="18.342" y1="1.916" y2="22.091"><stop stop-color="#01A9FF"></stop><stop offset="1" stop-color="#0160FF"></stop></linearGradient></defs>',
  ),
  // @lobehub/icons-static-svg@1.107.0 icons/hunyuan-color.svg
  hunyuan: brandIcon(
    '<circle cx="12" cy="12" fill="#0055E9" r="12"></circle><path d="M12 0c.518 0 1.028.033 1.528.096A6.188 6.188 0 0112.12 12.28l-.12.001c-2.99 0-5.242 2.179-5.554 5.11-.223 2.086.353 4.412 2.242 6.146C3.672 22.1 0 17.479 0 12 0 5.373 5.373 0 12 0z" fill="#A8DFF5"></path><path d="M5.286 5a2.438 2.438 0 01.682 3.38c-3.962 5.966-3.215 10.743 2.648 15.136C3.636 22.056 0 17.452 0 12c0-1.787.39-3.482 1.09-5.006.253-.435.525-.872.817-1.311A2.438 2.438 0 015.286 5z" fill="#0055E9"></path><path d="M12.98.04c.272.021.543.053.81.093.583.106 1.117.254 1.538.44 6.638 2.927 8.07 10.052 1.748 15.642a4.125 4.125 0 01-5.822-.358c-1.51-1.706-1.3-4.184.357-5.822.858-.848 3.108-1.223 4.045-2.441 1.257-1.634 2.122-6.009-2.523-7.506L12.98.039z" fill="#00BCFF"></path><path d="M13.528.096A6.187 6.187 0 0112 12.281a5.75 5.75 0 00-1.71.255c.147-.905.595-1.784 1.321-2.501.858-.848 3.108-1.223 4.045-2.441 1.27-1.651 2.14-6.104-2.676-7.554.184.014.367.033.548.056z" fill="#ECECEE"></path>',
  ),
});

const OPENAI_ICON_DETAILS = PROVIDER_ICONS.openai;

// Stage 2 vendor namespaces (matched right-to-left on slash path segments, e.g. `openrouter` → `deepseek`).
const VENDOR_NAMESPACES = Object.freeze({
  openai: PROVIDER_ICONS.openai,
  anthropic: PROVIDER_ICONS.claude,
  google: PROVIDER_ICONS.gemini,
  deepseek: PROVIDER_ICONS.deepseek,
  'deepseek-ai': PROVIDER_ICONS.deepseek,
  xai: PROVIDER_ICONS.grok,
  'x-ai': PROVIDER_ICONS.grok,
  qwen: PROVIDER_ICONS.qwen,
  alibaba: PROVIDER_ICONS.qwen,
  tongyi: PROVIDER_ICONS.qwen,
  zai: PROVIDER_ICONS.zai,
  'z-ai': PROVIDER_ICONS.zai,
  'zai-org': PROVIDER_ICONS.zai,
  zhipu: PROVIDER_ICONS.zai,
  zhipuai: PROVIDER_ICONS.zai,
  thudm: PROVIDER_ICONS.zai,
  bigmodel: PROVIDER_ICONS.zai,
  kimi: PROVIDER_ICONS.kimi,
  moonshot: PROVIDER_ICONS.kimi,
  moonshotai: PROVIDER_ICONS.kimi,
  minimax: PROVIDER_ICONS.minimax,
  minimaxai: PROVIDER_ICONS.minimax,
  doubao: PROVIDER_ICONS.doubao,
  bytedance: PROVIDER_ICONS.doubao,
  'bytedance-seed': PROVIDER_ICONS.doubao,
  volcengine: PROVIDER_ICONS.doubao,
  meta: PROVIDER_ICONS.meta,
  'meta-llama': PROVIDER_ICONS.meta,
  mistral: PROVIDER_ICONS.mistral,
  mistralai: PROVIDER_ICONS.mistral,
  cohere: PROVIDER_ICONS.cohere,
  'cohere-ai': PROVIDER_ICONS.cohere,
  perplexity: PROVIDER_ICONS.perplexity,
  stepfun: PROVIDER_ICONS.stepfun,
  'stepfun-ai': PROVIDER_ICONS.stepfun,
  tencent: PROVIDER_ICONS.hunyuan,
  'tencent-hunyuan': PROVIDER_ICONS.hunyuan,
  hunyuan: PROVIDER_ICONS.hunyuan,
});

// Stage 1 leaf model-family rules (matched against the normalized model name after the last `/`).
const LEAF_ICON_RULES = [
  [/^(?:gpt(?:\d|[-.\s_]|$)|o[1-9](?:[-.\s_]|$)|chatgpt(?:[-.\s_]|$)|codex(?:[-.\s_]|$))/, PROVIDER_ICONS.openai],
  [/^claude(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.claude],
  [/^(?:gemini|gemma)(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.gemini],
  [/^deepseek(?:\d|[-.\s_]|v\d|r\d|$)/, PROVIDER_ICONS.deepseek],
  [/^grok(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.grok],
  [/^(?:qwen|qwq|qvq)(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.qwen],
  [/^(?:(?:chat)?glm|zhipu|codegeex)(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.zai],
  [/^(?:kimi|moonshot)(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.kimi],
  [/^(?:minimax(?:\d|[-.\s_]|$)|abab\d)/, PROVIDER_ICONS.minimax],
  [/^(?:doubao(?:\d|[-.\s_]|$)|seed-(?:\d|coder|oss|pro|flash|thinking|vision)(?:[-.\s_]|$))/, PROVIDER_ICONS.doubao],
  [/^(?:code)?llama(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.meta],
  [/^(?:open-)?(?:mistral|mixtral|codestral|pixtral|ministral|devstral|magistral|mathstral|voxtral)(?:\d|[-.\s_]|$)/, PROVIDER_ICONS.mistral],
  [/^(?:command(?:$|[-._](?:a|r(?:\d+[a-z]?)?|light|nightly|vision|reasoning|translate)(?:[-.\s_]|$))|c4ai(?:[-.\s_]|$)|aya-(?:expanse|vision|23)(?:[-.\s_]|$))/, PROVIDER_ICONS.cohere],
  [/^(?:sonar|pplx)(?:[-.\s_]|$)/, PROVIDER_ICONS.perplexity],
  [/^step(?:-(?:\d|r\d|audio|video|flash|pro|mini|turbo|max)|\d+)(?:[-.\s_]|$)/, PROVIDER_ICONS.stepfun],
  [/^(?:hunyuan(?:\d|[-.\s_]|$)|hy(?:\d+(?:\.\d+)?|-(?:3d|\d+(?:\.\d+)?|t\d|turbo|turbos|flash|pro|lite|vision|video|world\d*|large|small|mini|standard|a\d+b))(?:[-.\s_]|$))/, PROVIDER_ICONS.hunyuan],
];

// Stage 3 official single-vendor API hosts only (never shared multi-vendor hubs).
const PROVIDER_HOSTS = Object.freeze({
  'api.openai.com': PROVIDER_ICONS.openai,
  'chatgpt.com': PROVIDER_ICONS.openai,
  'api.anthropic.com': PROVIDER_ICONS.claude,
  'anthropic.com': PROVIDER_ICONS.claude,
  'generativelanguage.googleapis.com': PROVIDER_ICONS.gemini,
  'api.deepseek.com': PROVIDER_ICONS.deepseek,
  'api.x.ai': PROVIDER_ICONS.grok,
  'dashscope.aliyuncs.com': PROVIDER_ICONS.qwen,
  'dashscope-intl.aliyuncs.com': PROVIDER_ICONS.qwen,
  'open.bigmodel.cn': PROVIDER_ICONS.zai,
  'api.bigmodel.cn': PROVIDER_ICONS.zai,
  'api.z.ai': PROVIDER_ICONS.zai,
  'api.zhipuai.cn': PROVIDER_ICONS.zai,
  'api.moonshot.cn': PROVIDER_ICONS.kimi,
  'api.moonshot.ai': PROVIDER_ICONS.kimi,
  'api.kimi.com': PROVIDER_ICONS.kimi,
  'api.minimax.chat': PROVIDER_ICONS.minimax,
  'api.minimaxi.com': PROVIDER_ICONS.minimax,
  'api.minimax.io': PROVIDER_ICONS.minimax,
  'api.llama.com': PROVIDER_ICONS.meta,
  'api.mistral.ai': PROVIDER_ICONS.mistral,
  'codestral.mistral.ai': PROVIDER_ICONS.mistral,
  'api.cohere.com': PROVIDER_ICONS.cohere,
  'api.cohere.ai': PROVIDER_ICONS.cohere,
  'api.perplexity.ai': PROVIDER_ICONS.perplexity,
  'api.stepfun.com': PROVIDER_ICONS.stepfun,
  'api.hunyuan.cloud.tencent.com': PROVIDER_ICONS.hunyuan,
  'hunyuan.tencentcloudapi.com': PROVIDER_ICONS.hunyuan,
});

const HOST_ICON_RULES = [
  [/^ark\.[a-z0-9-]+\.(?:volces|bytepluses)\.com$/, PROVIDER_ICONS.doubao],
  [/^[a-z0-9-]+\.openai\.azure\.com$/, PROVIDER_ICONS.openai],
  [/^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$/, PROVIDER_ICONS.qwen],
];

const BEDROCK_MODEL_PATTERN = /^(?:(?:us|eu|ap|apac|global|au|ca|jp|us-gov)\.)?([a-z0-9-]+)\.(.+)$/;

function parseModelDescriptor(raw) {
  const segments = String(raw || '').trim().toLowerCase().split('/').filter(Boolean);
  const namespaces = segments.slice(0, -1);
  let leaf = segments.pop() || '';
  leaf = leaf.replace(/^ft:/, '').replace(/[:@].*$/, '');
  const bedrock = BEDROCK_MODEL_PATTERN.exec(leaf);
  if (bedrock && Object.hasOwn(VENDOR_NAMESPACES, bedrock[1])) {
    namespaces.push(bedrock[1]);
    leaf = bedrock[2];
  }
  return { leaf, namespaces };
}

function iconDetailsFor(connection) {
  if (!connection) return undefined;
  if (connection.authType === 'siwc') return OPENAI_ICON_DETAILS;
  const { leaf, namespaces } = parseModelDescriptor(connection.model);
  if (leaf) {
    for (const [pattern, icon] of LEAF_ICON_RULES) {
      if (pattern.test(leaf)) return icon;
    }
  }
  for (let i = namespaces.length - 1; i >= 0; i--) {
    if (Object.hasOwn(VENDOR_NAMESPACES, namespaces[i])) return VENDOR_NAMESPACES[namespaces[i]];
  }
  if (connection.baseUrl) {
    try {
      const host = new URL(connection.baseUrl).hostname.toLowerCase();
      if (Object.hasOwn(PROVIDER_HOSTS, host)) return PROVIDER_HOSTS[host];
      for (const [pattern, icon] of HOST_ICON_RULES) {
        if (pattern.test(host)) return icon;
      }
    } catch { /* ignore invalid baseUrl */ }
  }
  return undefined;
}

module.exports = { OPENAI_ICON_DETAILS, PROVIDER_ICONS, iconDetailsFor };
