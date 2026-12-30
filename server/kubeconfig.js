import { loadYaml } from '@kubernetes/client-node';

// Go decodes these while reading the file, so kubectl refuses the whole file when one is damaged.
const BASE64_KEYS = ['certificate-authority-data', 'client-certificate-data', 'client-key-data'];
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const TEXT_KEYS = ['server', 'tls-server-name', 'proxy-url', 'certificate-authority', 'token', 'tokenFile', 'username', 'password', 'client-certificate', 'client-key', 'cluster', 'user', 'namespace'];
const LISTS = ['clusters', 'users', 'contexts'];
const refuse = (message) => Object.assign(new Error(message), { plain: true });
const isMap = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// Parses a kubeconfig, refusing what kubectl refuses. client-node alone accepts much more, and then a file works here but not in
// kubectl. The messages are shown to administrators and never quote the file, which holds credentials.
export function parseKubeconfig(text) {
  let config;
  try {
    config = text.trim() ? loadYaml(text) ?? {} : {};
  } catch (err) {
    if (/duplicat/i.test(err.reason)) throw refuse(`The same name is in it twice${err.mark ? `, near line ${err.mark.line + 1}` : ''}.`); // kubectl allows this, client-node cannot read it
    throw refuse(`There is a mistake in it${err.mark ? ` near line ${err.mark.line + 1}` : ''}. Check for missing spaces, colons, quotes or brackets.`);
  }
  if (!isMap(config)) throw refuse('It is not a kubeconfig file.');
  // Either may be missing or empty, but not wrong.
  if (config.apiVersion && config.apiVersion !== 'v1') throw refuse('Its "apiVersion" line must say v1.');
  if (config.kind && config.kind !== 'Config') throw refuse('Its "kind" line must say Config.');
  for (const key of LISTS) {
    const list = config[key] ?? [];
    if (!Array.isArray(list) || !list.every(isMap)) throw refuse(`Its "${key}" section must be a list.`);
    for (const entry of list) {
      const inner = entry[key.slice(0, -1)] ?? {};
      if (!isMap(inner)) throw refuse(`Something in its "${key}" section is not indented correctly.`);
      const notText = TEXT_KEYS.find((k) => (inner[k] ?? '') !== '' && typeof inner[k] !== 'string');
      if (notText) throw refuse(`Its "${notText}" must be text. Put the value in quotes.`);
      const damaged = BASE64_KEYS.find((k) => inner[k] !== undefined && inner[k] !== null && !(typeof inner[k] === 'string' && BASE64.test(inner[k].replace(/[\r\n]/g, ''))));
      if (damaged) throw refuse(`Its "${damaged}" is damaged.`);
    }
  }
  return config;
}
