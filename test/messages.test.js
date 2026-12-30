import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { plain } from '../src/messages.js';

const { warn } = console;
before(() => { console.warn = () => {}; });
after(() => { console.warn = warn; });

// As the API server, client-node and the sign-in tools word them.
const CASES = [
  ['PersistentVolumeClaim "data" is invalid: spec.resources.requests.storage: Forbidden: field can not be less than previous value', "A volume claim can't be made smaller. Enter its current size or a larger one."],
  ['persistentvolumeclaims "data" is forbidden: only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize', "This type of storage doesn't allow changing the size."],
  ['PersistentVolumeClaim "data" is invalid: spec: Forbidden: spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims\n  core.PersistentVolumeClaimSpec{', 'Only the size of a volume claim can be changed after it is created.'],
  ['pods is forbidden: User "dev" cannot list resource "pods" in API group "" in the namespace "team-a"', "The account in this cluster's config file isn't allowed to see pods in team-a. Ask whoever manages the cluster."],
  ['deployments.apps "web" is forbidden: User "system:serviceaccount:a:b" cannot patch resource "deployments" in API group "apps" in the namespace "x"', "The account in this cluster's config file isn't allowed to change deployments in x. Ask whoever manages the cluster."],
  ['nodes is forbidden: User "dev" cannot list resource "nodes" in API group "" at the cluster scope', "The account in this cluster's config file isn't allowed to see nodes. Ask whoever manages the cluster."],
  ['pods "web" is forbidden: User "dev" cannot create resource "pods/exec" in API group "" in the namespace "x"', "The account in this cluster's config file isn't allowed to open shells in x. Ask whoever manages the cluster."],
  ['pods "web" is forbidden: exceeded quota: team, requested: cpu=1, used: cpu=4, limited: cpu=4', 'This would go over the limit set for this namespace. Free something up, or ask whoever manages the cluster to raise the limit.'],
  ['Pod "web" is invalid: spec: Forbidden: pod updates may not change fields other than `spec.containers[*].image`,`spec.initContainers[*].image`', "Most settings of a running pod can't be changed. Edit what created it, such as its Deployment, instead."],
  ["StatefulSet.apps \"db\" is invalid: spec: Forbidden: updates to statefulset spec for fields other than 'replicas', 'ordinals', 'template' are forbidden", "This setting can't be changed after a StatefulSet is created. Delete the StatefulSet and create it again to change it."],
  ['Deployment.apps "web" is invalid: spec.selector: Invalid value: v1.LabelSelector{MatchLabels:map[string]string{"app":"x"}}: field is immutable', '"selector" can\'t be changed after it is created. To change it, delete this and create it again.'],
  ['Deployment.apps "web" is invalid: spec.template.metadata.labels: Invalid value: map[string]string{"app":"x"}: `selector` does not match template `labels`', "The selector doesn't match the labels on the pods. Make the two the same."],
  ['Deployment.apps "web" is invalid: spec.replicas: Invalid value: -1: must be greater than or equal to 0', '"replicas" must be 0 or more.'],
  ['Service "web" is invalid: spec.ports[0].port: Invalid value: 99999: must be between 1 and 65535, inclusive', '"port" must be between 1 and 65535, inclusive.'],
  ['Deployment.apps "web" is invalid: spec.template.spec.containers[0].image: Required value', '"image" is missing. Add it and save again.'],
  ['Service "web" is invalid: spec.type: Unsupported value: "Foo": supported values: "ClusterIP", "ExternalName", "LoadBalancer", "NodePort"', '"type" must be one of these: ClusterIP, ExternalName, LoadBalancer, NodePort.'],
  ['Service "web" is invalid: spec.ports[1].name: Duplicate value: "http"', 'Two entries have the same "name". Each needs its own.'],
  ["Deployment.apps \"web\" is invalid: spec.template.spec.containers[0].name: Invalid value: \"My App\": a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-'", '"name" isn\'t a valid name. Use only small letters, numbers and dashes, and start and end with a letter or number.'],
  ['strict decoding error: unknown field "spec.replicaz"', '"replicaz" isn\'t a setting Kubernetes knows. Check the spelling, and that it is in the right place.'],
  ['json: cannot unmarshal string into Go struct field DeploymentSpec.spec.replicas of type int32', '"replicas" has the wrong kind of value. It must be a number.'],
  ['json: cannot unmarshal number into Go struct field ObjectMeta.metadata.labels of type string', '"labels" has the wrong kind of value. It must be text. Put it in quotes.'],
  ["quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'", "One of the amounts isn't written correctly. Use values like 500m or 2 for CPU, and 512Mi or 2Gi for memory and storage."],
  ['admission webhook "validate.example.com" denied the request: images must come from our registry', 'A rule in the cluster blocked this: images must come from our registry'],
  ['Operation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again', 'Someone else changed this at the same time. Open it again and retry.'],
  ['pods "web-1" not found', '"web-1" isn\'t there any more. It may have been deleted.'],
  ['container "app" in pod "web-1" is waiting to start: ContainerCreating', "The container hasn't started yet. Try again in a moment."],
  ['container "app" in pod "web-1" is waiting to start: trying and failing to pull image', "The container hasn't started, because its image can't be downloaded."],
  ['connect ECONNREFUSED 10.0.0.1:6443', "Can't reach the cluster. Check your network or VPN, and that the cluster is running."],
  ['The operation was aborted due to timeout', 'The cluster took too long to answer. Check your network or VPN, then try again.'],
  ['Error when retrieving token from sso: Token has expired and refresh failed', 'Your AWS sign-in has expired. Run "aws sso login" on the computer running KubeAtrium, then try again.'],
  ['spawn aws ENOENT', "The sign-in program this cluster needs, such as aws, isn't installed on the computer running KubeAtrium."],
  ['Unauthorized', "The cluster didn't accept the sign-in details in its config file. They may have expired."],
  ['Widget "x" is invalid: spec.foo: SomethingNew: odd reason', "The cluster didn't accept these settings. Check what you changed."],
  ['HTTP-Code: 500 Message: Unknown Body: undefined Headers: {}', "The cluster couldn't do this. Try again in a moment."],
];

test('technical errors are put into plain words', () => {
  for (const [from, to] of CASES) assert.equal(plain(from), to, from);
  for (const [, to] of CASES) assert.doesNotMatch(to, /spec\.|Forbidden|RBAC|Invalid value|HTTP|\[\d/, to);
});

test("KubeAtrium's own messages are left as they are", () => {
  for (const text of ['Wrong username or password', 'Too many attempts. Try again in a minute.', "You don't have access to delete Pods in team-a. Ask an administrator.", 'At least one active administrator is required', 'uat.yaml is already uploaded',
    'User "u" signs in by running a command that uploaded files may not run. Only "aws eks get-token" and "gke-gcloud-auth-plugin" are allowed. If you trust this file, put it in ~/.kube on the machine running KubeAtrium.', 'metrics-server is not installed or not ready in this cluster', 'Nothing was changed, so there is nothing to save.', '']) {
    assert.equal(plain(text), text);
  }
});
