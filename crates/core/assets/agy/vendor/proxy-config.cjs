'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BlockList, isIP } = require('node:net');
const { URL, domainToASCII } = require('node:url');

const PROXY_MODES = ['system', 'custom', 'direct'];
const DEFAULT_PROXY_CONFIG = Object.freeze({ mode: 'system', url: '' });
const DIRECT = Object.freeze({ type: 'direct' });
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];
const bareHost = host => host.replace(/^\[(.*)\]$/, '$1');
const authority = host => host.includes(':') ? `[${host}]` : host;
const proxyName = /^(?:https?|all)_proxy$/i;

function parseProxyUrl(value) {
  let raw = typeof value === 'string' ? value.trim() : '';
  if (/^(?:[\w.-]+|\[[\da-f:.]+\]):\d+$/i.test(raw)) raw = `http://${raw}`;
  const match = /^(http|https|socks|socks5|socks5h):\/\/([^/?#\\\s]+)\/?$/i.exec(raw);
  if (!match) throw new Error('代理地址需为 HTTP、HTTPS 或 SOCKS5 主机和端口。');
  if (match[2].includes('@')) throw new Error('代理地址不支持内嵌账号或密码。');
  const type = match[1].toLowerCase().replace(/^socks.*$/, 'socks5');
  let endpoint;
  try {
    // Parse SOCKS hosts as special URLs too, so IDNA and IP normalization are consistent.
    endpoint = new URL(`${type === 'https' ? 'https' : 'http'}://${match[2]}`);
  } catch {
    throw new Error('代理主机或端口无效。');
  }
  const explicitPort = /:(\d+)$/.exec(match[2])?.[1];
  const standard = type === 'https' ? 443 : type === 'http' ? 80 : 1080;
  const port = explicitPort ? Number(explicitPort) : standard;
  if (!port || port > 65535) throw new Error('代理端口无效。');
  const host = bareHost(endpoint.hostname);
  return { type, host, port, url: `${type}://${authority(host)}:${port}` };
}

const normalizeProxyUrl = value => parseProxyUrl(value).url;

function validateProxyConfig(input) {
  if (!PROXY_MODES.includes(input?.mode)) throw new Error('网络代理模式无效。');
  return { mode: input.mode, url: input.mode === 'custom' ? normalizeProxyUrl(input.url) : '' };
}

function readProxyConfig(userData) {
  try {
    return validateProxyConfig(JSON.parse(fs.readFileSync(path.join(userData, 'proxy-config.json'), 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return { ...DEFAULT_PROXY_CONFIG };
    throw new Error('无法读取 Lab 网络代理设置。');
  }
}

function writeProxyConfig(userData, input) {
  const config = validateProxyConfig(input);
  const file = path.join(userData, 'proxy-config.json');
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return config;
}

function isLoopbackHost(hostname) {
  const host = bareHost(hostname).toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const version = isIP(host);
  if (version === 4) return host.startsWith('127.');
  if (version !== 6 || host.includes('%')) return false;
  const normalized = new URL(`http://[${host}]`).hostname;
  return normalized === '[::1]' || /^\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\]$/.test(normalized);
}

function matchesNoProxySubnet(host, entry) {
  const separator = entry.indexOf('/');
  const network = bareHost(entry.slice(0, separator));
  const prefix = entry.slice(separator + 1);
  const version = isIP(network);
  if (!version || version !== isIP(host) || !/^\d{1,3}$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)) return false;
  const family = `ipv${version}`;
  const subnet = new BlockList();
  subnet.addSubnet(network, Number(prefix), family);
  return subnet.check(host, family);
}

function matchesNoProxy(target, value = '') {
  const url = new URL(target);
  const host = bareHost(url.hostname).replace(/\.$/, '');
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return value.split(',').some(raw => {
    const entry = raw.trim().toLowerCase();
    if (entry === '*') return true;
    if (entry.includes('/')) return matchesNoProxySubnet(host, entry);
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    if (!match) return isIP(entry) === 6 && bareHost(domainToASCII(`[${entry}]`)) === host;
    if (match[2] && Number(match[2]) !== Number(port)) return false;
    const subdomainsOnly = /^\*?\./.test(match[1]);
    const domain = domainToASCII(match[1].replace(/^\*?\./, '').replace(/\.$/, ''));
    return Boolean(domain) && ((!subdomainsOnly && host === bareHost(domain)) || host.endsWith(`.${domain}`));
  });
}

function parsePacRoutes(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('无法解析系统代理配置。');
  const routes = [];
  const types = { PROXY: 'http', HTTPS: 'https', SOCKS5: 'socks5' };
  for (const entry of value.split(';')) {
    const directive = entry.trim();
    if (!directive) continue;
    if (directive.toUpperCase() === 'DIRECT') {
      routes.push(DIRECT);
      continue;
    }
    const match = /^(PROXY|HTTPS|SOCKS5)\s+(\S+:\d+)$/i.exec(directive);
    try {
      if (match) {
        routes.push(parseProxyUrl(`${types[match[1].toUpperCase()]}://${match[2]}`));
        continue;
      }
    } catch {
      // A malformed proxy takes the same path as an unsupported directive.
    }
    // Keep usable earlier routes, but never skip an unsupported directive (such as SOCKS4).
    if (routes.length) break;
    throw new Error('不支持的系统代理类型或地址。');
  }
  if (!routes.length) throw new Error('无法解析系统代理配置。');
  return routes;
}

const parsePacResult = value => parsePacRoutes(value)[0];
const hasProxyEnv = env => Object.keys(env).some(name => proxyName.test(name) && env[name]);

function resolveEnvProxy(target, env = process.env, { allowLoopback = false } = {}) {
  const url = new URL(target);
  if ((!allowLoopback && isLoopbackHost(url.hostname)) || matchesNoProxy(url, env.no_proxy || env.NO_PROXY)) return DIRECT;
  const value = (url.protocol === 'https:' ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY)
    || env.all_proxy || env.ALL_PROXY;
  return value ? parseProxyUrl(value) : DIRECT;
}

function mergeNoProxy(...values) {
  return [...new Set([...values.flatMap(value => (value || '').split(',').map(x => x.trim()).filter(Boolean)), ...LOOPBACK])].join(',');
}

function proxyEnvFor(proxy, existingNoProxy) {
  if (proxy.type === 'direct') return {};
  const noProxy = mergeNoProxy(existingNoProxy);
  const url = proxy.url;
  return { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url,
    ALL_PROXY: url, all_proxy: url, NO_PROXY: noProxy, no_proxy: noProxy };
}

function applyProxyEnv(target, descriptor) {
  if (hasProxyEnv(target)) {
    // Go's standard transport does not read ALL_PROXY; keep scheme-specific values in charge.
    const fallback = target.all_proxy || target.ALL_PROXY;
    if (fallback && !(target.HTTP_PROXY || target.http_proxy)) target.HTTP_PROXY = fallback;
    if (fallback && !(target.HTTPS_PROXY || target.https_proxy)) target.HTTPS_PROXY = fallback;
    return;
  }
  if (!descriptor?.env || !Object.keys(descriptor.env).length) return;
  const noProxy = mergeNoProxy(target.NO_PROXY, target.no_proxy, descriptor.env.NO_PROXY);
  Object.assign(target, descriptor.env, { NO_PROXY: noProxy, no_proxy: noProxy });
}

module.exports = { PROXY_MODES, DEFAULT_PROXY_CONFIG, DIRECT, validateProxyConfig, readProxyConfig, writeProxyConfig,
  normalizeProxyUrl, parseProxyUrl, isLoopbackHost, matchesNoProxy, parsePacResult, parsePacRoutes, hasProxyEnv,
  resolveEnvProxy, proxyEnvFor, applyProxyEnv };
