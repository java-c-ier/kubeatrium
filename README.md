# KubeAtrium

A fast, local Kubernetes dashboard in your browser, in the spirit of Lens. It reads the kubeconfig you already have, so every cluster you can reach with `kubectl` shows up automatically. You don't need to memorize kubectl commands, but each screen shows the equivalent one (with a copy button) so you can learn them as you go.

## Features

- **All your clusters** from `$KUBECONFIG` and every config file in `~/.kube`, in a Lens-style hotbar. EKS, GKE, AKS, kind, Docker Desktop and anything with an exec auth plugin work out of the box.
- **Cluster overview**: node, pod and workload counts, pod status breakdown, workloads that aren't fully ready, pods needing attention and recent warning events, for the whole cluster or one namespace.
- **Browse**: Nodes, Namespaces, Events, Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, ConfigMaps, Secrets, HPA, Services, Ingresses, PVCs, PVs and StorageClasses. Lists are sortable and searchable (press `/`) and refresh every 10 seconds while they are open.
- **Resource usage** (the `kubectl top` equivalent, needs [metrics-server](#resource-usage)):
  - CPU and memory columns on Pods, Nodes, Deployments, StatefulSets and DaemonSets, shown against limits, requests or allocatable.
  - Cluster CPU and memory on the overview, with the top pods by CPU and by memory.
  - A Resource Usage page that totals usage, requests, limits and share of the cluster per namespace or per workload.
  - Trend sparklines covering the last 15 minutes for the cluster, nodes, namespaces and pods.
- **Details drawer**: overview, YAML, events, related pods, resource usage, secret reveal/copy, plus a kubectl cheat sheet for the selected object.
- **Command palette** (`⌘K` / `Ctrl+K`): jump to any view, resource, namespace or cluster.
- **Logs**: live follow, filter with highlighting, previous container, timestamps, tail size and download.
- **Shell**: an interactive terminal into any container (xterm.js).
- **Port forwarding** from a pod or service port to localhost with one click, with a list of active forwards.
- **Edit YAML**: change a live resource in its YAML tab. You review the changed lines before saving, misspelled fields are refused, and so is a save over someone else's change to the same field. Pods pick the change up: a workload restarts its own, and a ConfigMap or Secret restarts the Deployments, StatefulSets and DaemonSets that use it, where the user has Restart access.
- **Safe writes**: delete, scale and rollout restart, each behind a confirmation dialog. On production contexts (name contains `prod`) each dialog shows a warning, deleting and saving YAML also need the resource name typed in, and opening a shell asks first.
- **Users and access rules**: administrators choose, per user, which clusters, namespaces, resources and actions are allowed ([details](#users-and-access)).
- **Light and dark themes**: follows your OS by default, with a toggle in the top bar.
- **Your local time**: times use your browser's time zone and a 12-hour clock; YAML keeps the cluster's original UTC values.

## Install and run

Requires Node.js 22.19+ and whatever auth tools your kubeconfig uses (for example the `aws` CLI for EKS). It also needs [Yarn](https://yarnpkg.com) 4; to get it through Node's corepack, run `corepack enable` and then `corepack prepare yarn@4.19.0 --activate`.

```sh
yarn install
yarn start
```

KubeAtrium starts on port 7878, or the next free port if that one is busy, and opens your browser automatically. The first start opens a setup link where you create the administrator account.

```
yarn start --port 9000    # use this port
yarn start --no-open      # don't open a browser
yarn dev                  # development mode with hot reload
```

## Several kubeconfig files

KubeAtrium reads `$KUBECONFIG` (or `~/.kube/config`) and every other config file directly inside `~/.kube`. New and changed files are picked up when you sign in or reload the page; **Reload kubeconfig** on the Clusters page does it at once.

Administrators can also **upload** config files in the **Admin panel**, under **Clusters**, which lists the uploaded files and the clusters in each. An uploaded file is stored in KubeAtrium's own database with its credentials, never shown again, and used just like the others; its clusters are called `name [uploaded/file]`. Removing it also removes its clusters' access rules. Because an uploaded file is used with the rights of the machine running KubeAtrium, it may not point to other files (`kubectl config view --flatten --raw` puts everything inside) or run commands, except `aws eks get-token` and `gke-gcloud-auth-plugin`, which must be installed on that machine. Those two hand that machine's cloud sign-in to the server, so their clusters need an EKS address or a GKE address ending in `gke.goog`, with no proxy or changed certificate checks. Files that need more can go in `~/.kube` there.

In the **Admin panel**, under **Clusters**, administrators can rename, hide or rearrange clusters. The order applies to everyone, wherever clusters are listed. A new name only changes what KubeAtrium shows; access rules, kubectl commands and the kubeconfig file keep the original. Hiding a cluster hides it from everyone and blocks access through KubeAtrium, but changes neither the cluster nor the kubeconfig file. Show it again from the same place.

A file that `kubectl` would refuse, for example because of a YAML mistake or a wrong `apiVersion`, is skipped here too. Administrators are told which file and why, and all other clusters keep working. When `$KUBECONFIG` lists several files, one broken file means that none of them is used, as in `kubectl`.

Files are kept apart, not merged, because clusters often share names such as `kubernetes-admin@kubernetes`. Clusters from the other files are shown as `name [file]`, access rules refer to them that way, and the kubectl commands shown include `--kubeconfig`. A cluster counts as production when its name or its file's name contains `prod`. Access rules for **All clusters** also cover clusters you add later.

## Resource usage

CPU and memory numbers come from the Kubernetes metrics API, the same source as `kubectl top`. That API is served by [metrics-server](https://github.com/kubernetes-sigs/metrics-server), which many clusters (including EKS) don't install by default. Without it, KubeAtrium says so and everything else keeps working.

To install it:

```sh
# EKS, managed by AWS
aws eks create-addon --cluster-name <name> --addon-name metrics-server

# any cluster
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
```

KubeAtrium samples metrics every 15 seconds and keeps 15 minutes of history in memory for the trend lines. Sampling starts when you open a cluster and stops after 5 minutes without anyone viewing it. History resets when KubeAtrium restarts.

## Users and access

Administrators can do everything. In the **Admin panel**, under **Users**, they add users, edit their details and role, reset passwords, and make accounts active or inactive. Everyone can change their own password from the account menu at the top right.

Everyone else starts with nothing and gets access through rules, which administrators set under **Access**. A rule names a cluster (or all), its namespaces (or all), and the allowed actions for each resource:

| Action | Applies to |
| --- | --- |
| View | every resource |
| Reveal | secret values; without it users see only the key names |
| Logs, Shell | pods |
| Forward | pods and services |
| Scale | Deployments and StatefulSets |
| Restart | Deployments, StatefulSets and DaemonSets |
| Edit | the YAML of every resource except events and secrets; only administrators edit secrets |
| Delete | every resource except events |

- Rules add up. Nothing is allowed unless a rule allows it.
- Rules can't overlap: a user has either **All clusters** rules or rules for single clusters, and only one rule for the same cluster and namespaces.
- Nodes, persistent volumes and storage classes don't belong to a namespace, so they need a rule for all namespaces.
- Changes apply to the next request, and end logs, shells and port forwards the user may no longer use.
- **Shell** also exposes secrets mounted in the pod.
- **Edit** on anything that runs pods is powerful: its user can run any container in the namespace and read its secrets. Only administrators can give pods access to the node they run on (`hostPath`, `privileged`, `hostNetwork` and similar), change pods that already have it, or change a pod's service account, or a ConfigMap that pods with such access read. Only administrators can change a Service that uses `externalIPs`, or an Ingress's hosts, paths, class and annotations. These limits only apply to edits made here; to enforce them for everyone, use [Pod Security](https://kubernetes.io/docs/concepts/security/pod-security-admission/) in the cluster.
- KubeAtrium always talks to the cluster with *your* kubeconfig. Its rules limit what people do through KubeAtrium, not what they can do with their own `kubectl`.

The **Audit log** page, for administrators, lists who changed a resource, opened a shell or port forward, read secret values, signed in, or changed users, access rules and clusters, when, and whether it worked. Commands typed in a shell, sign-outs and single wrong passwords are not recorded. Search it by words, action and date. Entries older than 90 days are deleted for good; anyone who can write to the database can also change them.

Users, access rules, cluster names and the audit log are stored in a SQLite database, `~/.kubeatrium/kubeatrium.db` (or in `$KUBEATRIUM_HOME`), with passwords hashed by scrypt. It also holds the key that signs sessions, so keep it private. To back it up, stop KubeAtrium and copy `kubeatrium.db`, together with `kubeatrium.db-wal` if that is still there after a crash: it then holds the latest changes. Only one KubeAtrium can use it at a time.

Older versions kept this in `auth.json` and `audit.log`. They are moved into the database on the first start and kept as `.bak` files, which you can delete once everything works.

If every administrator is locked out, stop KubeAtrium, delete `kubeatrium.db` and any files whose names start with `kubeatrium.db-`, and start it again. This removes all users, rules and the audit log.

### Sharing it through Apache

To share KubeAtrium, run it on one machine with Apache 2.4.47 or newer in front. Apache serves the pages and passes the rest to KubeAtrium, at whatever name or IP the server has. Run `yarn build`, copy the contents of `dist/` to `/var/www/html/k8s/`, and keep KubeAtrium running with `node bin/kubeatrium.js --no-open --port 7878`. With the modules `proxy`, `proxy_http` and `headers` enabled, this serves it at `/k8s`:

```apache
ProxyPass /k8s/ws/  http://127.0.0.1:7878/ws/  upgrade=websocket timeout=43200
ProxyPass /k8s/api/ http://127.0.0.1:7878/api/ timeout=120
ProxyPassReverseCookiePath / /k8s/
<Directory /var/www/html/k8s>
    Header always set Content-Security-Policy "frame-ancestors 'none'"
    Header always set X-Frame-Options DENY
    Header always set X-Content-Type-Options nosniff
    Header always set Cache-Control no-cache
</Directory>
```

Leave `ProxyPreserveHost` off. Another proxy must send `Host: localhost` and the address people opened in `X-Forwarded-Host`. Use HTTPS unless everyone is on a network you trust: over plain HTTP, passwords and secrets can be read on the way. Port forwards open on the machine running KubeAtrium, so remote users can't reach them.

## Security

- The server only listens on `127.0.0.1` and rejects requests whose `Host` isn't localhost (DNS-rebinding protection).
- Signing in sets a JWT in an HttpOnly, SameSite=Strict cookie that lasts 12 hours. It only identifies the user; access rules are checked on the server for every request.
- Signing out ends the session on the server, along with its logs and shells, so a copy of the cookie stops working. Changing a password signs out that user's other sessions.
- Five wrong passwords lock a username for a minute. Behind a proxy, the lock applies per caller address, which the proxy must append to `X-Forwarded-For`; Apache does. Without that header everyone counts as one caller.
- Port forwards open at `127.0.0.1` while KubeAtrium runs at `localhost`, because browsers send cookies to every port of a host. Don't open a forward at the same host name as KubeAtrium.
- Other pages cannot show KubeAtrium in a frame.
- Cross-origin writes and WebSocket connections are rejected.
- Your kubeconfig and credentials never leave your machine. KubeAtrium talks directly to your API servers using the official `@kubernetes/client-node`.

## Development

```sh
yarn install
yarn dev              # live server: UI changes appear on save, server changes restart it
yarn build            # production build into dist/
yarn test             # access rules, editing, audit log and more, against a fake cluster
```

Layout:

| Path | What |
| --- | --- |
| `bin/kubeatrium.js` | CLI entry: args, start server, open browser |
| `server/index.js` | Express API, permission checks, WebSocket routing |
| `server/auth.js` | users, passwords and JWT sessions |
| `server/overview.js` | the Overview page's numbers, from full lists |
| `server/audit.js` | audit log |
| `server/db.js` | SQLite storage for users, rules, settings and the audit log |
| `server/limits.js` | which pod changes are for administrators only |
| `server/kubeconfig.js` | refuses the kubeconfig files that kubectl refuses |
| `server/upload.js` | checks on uploaded kubeconfig files |
| `server/kube.js` | kubeconfig contexts and generic resource CRUD |
| `server/streams.js` | logs, exec and port-forward |
| `server/metrics.js` | metrics sampler and usage history |
| `shared/kinds.js` | resource kinds known to both server and UI |
| `shared/permissions.js` | actions and access rule evaluation |
| `shared/edit.js` | what a YAML edit may change, and what it changed |
| `shared/status.js`, `shared/usage.js` | pod health and resource usage rules |
| `shared/quantity.js` | Kubernetes CPU and memory quantity parsing |
| `src/` | React UI |

## Roadmap

- Access rules tied to a cluster's address, not only its name
- Custom resources (CRDs)

## Maintainer

Maintained by [Jimut Kumar Sahoo](https://github.com/java-c-ier).

## License and credits

KubeAtrium is licensed under the [Apache License 2.0](LICENSE).

It is based on [kubeglass](https://github.com/Seetaramayya/kubeglass) by Seeta Ramayya Vadali, used under the same license, and has been changed substantially since: sign-in and access rules, the admin panel, the audit log, YAML editing, config uploads and more were added, and many of the original files were modified.
