// Puts what Kubernetes, the network and sign-in tools report into plain words. Anything not recognised as technical, such as
// KubeAtrium's own messages, is returned as it is. The original stays in the browser's console and the audit log.

const VERBS = { get: 'see', list: 'see', watch: 'see', create: 'create', update: 'change', patch: 'change', delete: 'delete' };
const REACH = "Can't reach the cluster. Check your network or VPN, and that the cluster is running.";
export const NOT_RUNNING = "KubeAtrium isn't responding. Check that it's still running.";

// "spec.template.spec.containers[0].image" -> "image"
const fieldOf = (path) => path.replace(/^.*\[([^\]\d][^\]]*)\]$/, '$1').replace(/\[[^\]]*\]/g, '').split('.').at(-1);

// The first match wins, so the specific ones come first. Each turns the match into a message.
const RULES = [
  // Permissions of the account in the kubeconfig
  [/forbidden: User ".*?" cannot (\w+) resource "([^"]+)"(?:.*in the namespace "([^"]+)")?/s, ([, verb, resource, ns]) => {
    const what = { 'pods/exec': 'open shells', 'pods/log': 'read logs', 'pods/portforward': 'forward ports' }[resource] || `${VERBS[verb] || verb} ${resource.split('/')[0]}`;
    return `The account in this cluster's config file isn't allowed to ${what}${ns ? ` in ${ns}` : ''}. Ask whoever manages the cluster.`;
  }],
  [/forbidden: User |^forbidden$/i, () => "The account in this cluster's config file isn't allowed to do this. Ask whoever manages the cluster."],
  [/^unauthorized$|the server has asked for the client to provide credentials/i, () => "The cluster didn't accept the sign-in details in its config file. They may have expired."],

  // Volume claims
  [/requests\.storage: Forbidden: field can not be less than/, () => "A volume claim can't be made smaller. Enter its current size or a larger one."],
  [/only dynamically provisioned pvc can be resized/, () => "This type of storage doesn't allow changing the size."],
  [/spec: Forbidden: spec is immutable after creation except resources/, () => 'Only the size of a volume claim can be changed after it is created.'],

  // Things that cannot change once created
  [/pod updates may not change fields other than/, () => "Most settings of a running pod can't be changed. Edit what created it, such as its Deployment, instead."],
  [/updates to (\w+) spec for fields other than/, () => "This setting can't be changed after a StatefulSet is created. Delete the StatefulSet and create it again to change it."],
  [/([\w.[\]"/-]+): Invalid value: .*field is immutable/s, ([, path]) => `"${fieldOf(path)}" can't be changed after it is created. To change it, delete this and create it again.`],
  [/field is immutable/, () => "This can't be changed after it is created. To change it, delete this and create it again."],

  // Limits and rules set in the cluster
  [/exceeded quota/, () => 'This would go over the limit set for this namespace. Free something up, or ask whoever manages the cluster to raise the limit.'],
  [/admission webhook "[^"]*" denied the request:?\s*(.*)/s, ([, why]) => `A rule in the cluster blocked this${why ? `: ${why}` : '.'}`],
  [/failed calling webhook/, () => "Part of the cluster that checks changes isn't responding, so nothing was saved. Try again in a moment."],
  [/violates PodSecurity/, () => "The cluster's security rules don't allow a pod with these settings."],

  // Mistakes in what was typed
  [/unknown field "([^"]+)"/, ([, path]) => `"${fieldOf(path)}" isn't a setting Kubernetes knows. Check the spelling, and that it is in the right place.`],
  [/duplicate field "([^"]+)"/, ([, path]) => `"${fieldOf(path)}" is there twice. Remove one of them.`],
  [/cannot unmarshal (\w+) into Go (?:struct field|value of type) ?(\S+)?(?: of type (\S+))?/, ([, , path, type]) => {
    const kind = /int|float/.test(type) ? 'a number' : /bool/.test(type) ? 'true or false' : /^string$/.test(type) ? 'text. Put it in quotes' : /^\[\]/.test(type) ? 'a list' : null;
    return `${path && type ? `"${fieldOf(path)}"` : 'Something'} has the wrong kind of value.${kind ? ` It must be ${kind}.` : ''}`;
  }],
  [/quantities must match the regular expression|unable to parse quantity/, () => "One of the amounts isn't written correctly. Use values like 500m or 2 for CPU, and 512Mi or 2Gi for memory and storage."],
  [/`selector` does not match template `labels`/, () => "The selector doesn't match the labels on the pods. Make the two the same."],
  [/([\w.[\]"/-]+): Required value/, ([, path]) => `"${fieldOf(path)}" is missing. Add it and save again.`],
  [/([\w.[\]"/-]+): Unsupported value: .*?: supported values: ([^\]]+)/s, ([, path, values]) => `"${fieldOf(path)}" must be one of these: ${values.replace(/"/g, '').trim()}.`],
  [/([\w.[\]"/-]+): Duplicate value/, ([, path]) => `Two entries have the same "${fieldOf(path)}". Each needs its own.`],
  [/([\w.[\]"/-]+): (?:Invalid value|Too long|Too many).*(?:RFC 1123|RFC 1035|DNS-1\d+)/s, ([, path]) => `"${fieldOf(path)}" isn't a valid name. Use only small letters, numbers and dashes, and start and end with a letter or number.`],
  [/([\w.[\]"/-]+): Invalid value: (?:"(?:[^"\\]|\\.)*"|[\w.-]+): (must be [\w ,.-]{1,80}?)(?:, \w+[.:\[]|\]|$)/, ([, path, why]) => `"${fieldOf(path)}" ${why.replace(/greater than or equal to 0$/, '0 or more').replace(/greater than or equal to (\S+)$/, '$1 or more').replace(/less than or equal to (\d\S*)$/, '$1 or less')}.`],
  [/([\w.[\]"/-]+): (?:Invalid value|Too long|Too many)/, ([, path]) => `"${fieldOf(path)}" has a value that isn't allowed.`],
  [/([\w.[\]"/-]+): Forbidden/, ([, path]) => `"${fieldOf(path)}" can't be set or changed here.`],

  // The object itself
  [/object has been modified|operation cannot be fulfilled/i, () => 'Someone else changed this at the same time. Open it again and retry.'],
  [/"([^"]+)" already exists/, ([, name]) => `"${name}" already exists.`],
  [/^[\w.]+ "([^"]+)" not found$/, ([, name]) => `"${name}" isn't there any more. It may have been deleted.`],
  [/could not find the requested resource/, () => "This cluster doesn't have this kind of resource."],

  // Logs and shells
  [/waiting to start: (?:trying and failing to pull image|image can't be pulled|ImagePull|ErrImage)/i, () => "The container hasn't started, because its image can't be downloaded."],
  [/waiting to start|PodInitializing|ContainerCreating/, () => "The container hasn't started yet. Try again in a moment."],
  [/container not found|container .* is not (?:running|valid)|cannot exec in a stopped/i, () => "The container isn't running, so this isn't possible right now."],
  [/executable file not found in \$PATH|"sh": .*no such file/, () => "This container has no shell, so one can't be opened."],

  // Reaching the cluster and signing in to it
  [/ExpiredToken|InvalidClientTokenId|(?:SSO|token|session)\b.*\b(?:expired|refresh failed|invalid)|aws sso login/i, () => 'Your AWS sign-in has expired. Run "aws sso login" on the computer running KubeAtrium, then try again.'],
  [/CERT_HAS_EXPIRED|certificate has expired/i, () => "The cluster's security certificate has expired. Whoever manages the cluster has to renew it."],
  [/self.signed certificate|unable to verify|unable to get (?:local )?issuer|UNABLE_TO_|ALTNAME/i, () => "The cluster's security certificate isn't trusted. Check that its config file is the right one."],
  [/ENOTFOUND|no such host|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|other side closed|fetch failed/i, () => REACH],
  [/ETIMEDOUT|timed? ?out|timeout|context deadline exceeded/i, () => 'The cluster took too long to answer. Check your network or VPN, then try again.'],
  [/ENOENT|executable file not found|\bspawn\b/i, () => "The sign-in program this cluster needs, such as aws, isn't installed on the computer running KubeAtrium."],

  // Technical, but not known
  [/^.*? is invalid: (.*)/s, () => "The cluster didn't accept these settings. Check what you changed."],
  [/HTTP-Code|HTTP request failed|Internal error|rpc error|json:|strconv\.|strict decoding|unexpected server response/i, () => "The cluster couldn't do this. Try again in a moment."],
];

export function plain(message) {
  const text = String(message ?? '').trim();
  for (const [pattern, say] of RULES) {
    const match = text.match(pattern);
    if (!match) continue;
    console.warn('KubeAtrium:', text); // for whoever has to look into it
    return say(match);
  }
  return text;
}
