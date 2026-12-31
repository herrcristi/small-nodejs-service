# Design

How the project is built, and how to extend it. For the ideas and the reasons behind them, start with the [project README](../README.md); for the API and the configuration, see the [detailed README](../README.details.md).

## Contents

- [Goals and constraints](#goals-and-constraints)
- [Layers](#layers)
- [Anatomy of a service](#anatomy-of-a-service)
- [Services talking to each other](#services-talking-to-each-other)
- [Start-up and wiring](#start-up-and-wiring)
- [Tenancy in the data](#tenancy-in-the-data)
- [Authorization](#authorization)
- [Writes: the usual sequence](#writes-the-usual-sequence)
- [Extending the project](#extending-the-project)
- [Conventions](#conventions)
- [Placeholders](#placeholders)

## Goals and constraints

- **Many schools, one platform.** Each school is a tenant with its own data. One person can belong to several schools with a different role in each.
- **Security first.** Every request and every service call is authenticated and authorized. The UI never decides.
- **Fast reads.** Lists should be one read. Related data is embedded in the records that show it, and kept current by notifications (or joined on read, per relationship).
- **Small and explicit.** A service is a handful of files with the same shape. The same code runs in one process or several.
- **Closed system.** Nobody signs up. Admins invite.

## Layers

```mermaid
flowchart TD
  ui["Vue UI"] --> web["Web server: CORS, security headers, parsers, request context"]
  web --> auth["Auth middleware: token, tenant membership, role for the route"]
  auth --> router["Router: the routes of one service"]
  router --> controller["Controller: HTTP in, HTTP out"]
  controller --> service["Service: validation and business rules"]
  service --> db["Database module: collections and indexes"]
  service --> rest["REST wrappers: the only way to other services"]
  service --> events["Events and notifications"]
```

| Layer                                        | Does                                                                                                              | Does not                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Web server (`src/core/web-server/`)          | Cross-origin rules, security headers, body parsing, builds the request context `req._ctx`                         | Know about any service                                        |
| Auth middleware (`src/services/users-auth/`) | Validates the token, the membership of the tenant, and the role for the exact route                               | Run business rules                                            |
| Router                                       | Lists the routes of one service                                                                                   | Contain logic                                                 |
| Controller                                   | Turns an HTTP request into a service call and the result into an HTTP response                                    | Validate bodies or reach other services                       |
| Service                                      | Validates input (Joi), applies the rules, orchestrates the steps of an operation, raises events and notifications | Build HTTP responses or touch another service's data directly |
| Database module                              | Gives the collection for a tenant and creates its indexes                                                         | Hold business rules                                           |
| REST wrapper (`src/services/rest/`)          | The single way one service calls another                                                                          | Be bypassed                                                   |

## Anatomy of a service

Every domain service has the same files under `src/services/<service>/`:

| File                              | Role                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `<service>.constants.js`          | Paths (`/api/v1/...` and `/api/internal_v1/...`), service names, type, statuses, roles                                                          |
| `<service>.router.js`             | The routes                                                                                                                                      |
| `<service>.controller.js`         | The handlers                                                                                                                                    |
| `<service>.service.js`            | Validators, the configuration of references and notifications, and the operations                                                               |
| `<service>.references.service.js` | What the service does when the objects of the other services change: `notification` and `resync`. It calls the service, never the other way     |
| `<service>.references.<source>.service.js` | The same for one of these services, when there are several: `students.references.groups.service.js` has what the students do when the groups change |
| `<service>.database.js`           | The collection for a tenant, and its indexes                                                                                                    |
| `<service>.config.js`             | Its setup in the process that runs it: its start, the services notified of its changes, how it is called, its setup after the start, its routes |
| `<service>.Dockerfile`            | Its container, when it runs alone (`npm run dockers:allremote`)                                                                                 |

and a wrapper `src/services/rest/<service>.rest.js` that other services use to call it. The services are: schools, users, users-auth, events, admins, students, professors, classes, locations, groups, schedules, jobs (the progress of the long works of the others), and resync (the notifications that could not be delivered, and the regular resync of the references).

## Services talking to each other

A service never imports another service's code or database. It calls the other service's REST wrapper. The wrapper decides how the call travels:

```mermaid
flowchart LR
  a["Service A"] --> w["REST wrapper of B"]
  w -->|"same process: local call"| b["Service B"]
  w -->|"separate process: internal REST route with a signed service token"| b
```

- **Local call:** the wrapper calls the function of service B in the same process. This is the default (`npm start`).
- **Internal REST:** the wrapper calls `/api/internal_v1/...` on service B, with a short-lived signed service token and the original request context (user, tenant, request id, language). Internal routes refuse calls without a valid token. This is how the services call each other when they run in several processes or containers (`npm run clusters`, `npm run allremote`, `npm run dockers`, `npm run dockers:allremote`).
- **Retries:** a call that did not reach the service (a process that stops, starts again) is tried again, 4 attempts in all with pauses that double (about 200, 400, 800 ms, part of each random). A call that can be repeated (a read, a put, a notification) is also tried again when its connection closes before the answer or a proxy answers `502` / `504`, and a notification whose handler failed (`500`) is delivered again (the handlers are idempotent), also in one process. A `503` never is: the service or its database is overloaded, and under high usage another attempt adds load where there is already too much. A post, a patch or a delete that may have been done is not repeated. A notification that still could not be delivered is in the answer of `raiseNotification`: the service that has the change gives it to the resync service, which saves it and calls the other service later. Everything that the resync service does is saved in the database first; its queues are only signals, with the id of the school, so nothing is lost when a process stops, and what was saved together is done together. Each service that it calls has its own queue and its own lock in each school, so one that is stopped, or hangs, does not stop the others, and only this one is called again.
- **Lists:** a list of all the objects of another service (`getAll`) is read in chunks of 10,000 (the most a list route gives at once), sorted by the sort asked and then by the id, so no chunk skips or repeats an object. When it is sorted only by the id (no sort asked) a chunk starts after the last id of the previous one, which the index finds directly; with another sort it starts at a position, slow for a very large list.
- **By ids:** the objects that another service references (`getAllByIDs`) are read with one internal call for each 5000 ids (`POST /api/internal_v1/<service>/get-by-ids`), with the ids in its body.

Each wrapper function names the local function to call (`localCall`) and the REST path to use, so moving a service to its own process is configuration, not a rewrite.

## Start-up and wiring

`src/index.js` checks the environment and reads from its command line the mode and the process: `node index.js alllocal` (`npm start`), or `node index.js <mode> <process>` for a process of a mode of several (`node index.js clusters events`). A mode is a list of processes, each with its services (`src/services/config.services.<mode>.js`), and each service has its config (`src/services/<service>/<service>.config.js`).

A process initialises the translations and calls `src/services/config.services.js`, which, for its services:

1. initialises them (`init`: the databases, indexes, providers, then the service),
2. subscribes the services notified of their changes (`initNotifications`: a service raises its notifications in its own process, so its subscriptions are there),
3. registers the calls between the services with the communication layer (`initComms`: each service adds itself to the direct calls and the paths of its routes to the REST calls): a service of this process is called directly, and every service has its REST address (the host and the port of the process that runs it),

then the web server starts with their routers, and their setup runs (`setup`): the Portal School is created if it is missing, then the first portal admin is invited if one is configured and none exists yet.

With one process (`alllocal`) that is all. With several (`clusters`, `allremote`), each process starts on its own, in any order: a process on this machine (`tools/local/processes.sh`, `npm run clusters`), a container (`tools/dockers/`, `npm run dockers`), or a pod (`tools/kubernetes/`, `npm run kubernetes`). In a container no process runs as root. It serves the internal routes, and its setup is tried again for up to a minute while the services it calls do not answer yet. The gateway is a service of its own (`src/gateway/`, `node gateway <mode>`): on the port of the API, it sends each request to the process of its service, and never sends an internal route.

The session and the user of a request are cached (`src/services/cache/`) in the memory of the process that reads them: users-auth and users read them by id through `CacheService`. It follows the change stream of the database, so one changed by anyone leaves it. Nothing else is cached. It is not a service of the modes, and nobody calls it from another process. The database utilities know nothing about it, and without the change stream the two services read the database. When the stream is disconnected, the whole cache is emptied. When a process has several pods, the requests of a session go to the same one (`src/core/utils/affinity.utils.js`). See [The cache](../README.details.md#the-cache).

## Tenancy in the data

- **Global collections:** schools, users, and users-auth (the memberships are stored in the user).
- **Per-school collections:** admins, students, professors, classes, locations, groups, schedules, events, and jobs, named from the service and the tenant (`<service>_<tenantID>`; the inner jobs in `jobs-inner_<tenantID>`, the notifications that could not be delivered, and the resyncs of all the references that wait, in `resync_<tenantID>`), each with its own indexes. What the resync service has to do for each school and for each of its target services, and when, is in one collection for all of them, `resync`.
- **Size of an object:** at most 16 MB with all its referenced objects (a limit of MongoDB, also for one call and for an answer that is a single object); an answer with many objects is not limited ([details](../README.details.md#the-16-mb-limit-of-the-database)).
- The tenant used for a request comes from the **verified** context, never from a value the client chooses freely. A service that works on tenant data refuses a request without one.

## Authorization

`src/services/config.roles.routes.json` lists, for each role, the routes it may call. Besides the roles:

- `all`: routes any logged-in user may call without a school (logout, session, own password).
- `portal-admin`: routes for portal admins, valid only with the Portal School as the tenant.
- `current-user`: routes a person may call on their own records only (the id in the path must be theirs): its user record (the profile), and only the read of its own student or professor record.
- `deny-not-current-school`: routes that are valid only for the selected school itself.
- `agreements-pending`: the only routes of a person that has not accepted the current agreements (accept them, read itself, log out, delete the account).

A route that is not listed for the user's role in the selected school is refused.

What a route shows is decided after it, in `src/services/roles.permissions.js`: one object for each list (students, professors, groups, schedules) with the filter of what the roles of the caller see (added to the read itself), the fields that a search or a sort can not use, and what is removed from the answer (the emails of the others for a student, the other students by the setting of the school). An admin and a call of another service are not restricted. The rules are in [the detailed README](../README.details.md#memberships-and-roles).

## Writes: the usual sequence

Most operations follow the same steps, in this order:

```mermaid
flowchart LR
  v["Validate input"] --> c["Load the service configuration"]
  c --> p["Populate references"]
  p --> t["Translate"]
  t --> d["Database operation"]
  d --> e["Raise an event"]
  e --> n["Raise a notification"]
```

Multi-step operations (signup, invite) also define what to undo when a later step fails: signup deletes the school if inviting its first admin fails, and invite deletes the user if the login record cannot be created.

The event names who did it: the logged-in user, or the user of a flow without a login (`setup` at the start, `cleanup pending` for the timers that remove what was not used in time, `anonymous` for a public form). The notification is delivered to each subscriber, whose handler does all the objects of it: a failure of one object is logged, the next objects are still done, the objects whose copies changed are notified again, and the first failure is returned.

## Extending the project

### Add a route

1. Add the route to the service's router and the handler to its controller.
2. Put the logic in the service, with a Joi validator for the input.
3. Add the route to `config.roles.routes.json` for exactly the roles that need it.
4. If other services or the UI call it, add the function to the REST wrapper and to `ui/src/api/api.js`.
5. Add tests (see [testing.md](testing.md)), including the role check.

### Add a service

1. Create the files above, with the same shape as an existing service, and its REST wrapper.
2. Create its config `<service>.config.js`, with the same shape as an existing one (`init`, `initNotifications`, `getReferences`, `initComms`, `setup`, `getRoutes`), and add it to the three modes (`config.services.alllocal.js`, `config.services.clusters.js` in the cluster it fits, `config.services.allremote.js`). Create its container file `<service>.Dockerfile`, its container in `tools/dockers/docker-compose.allremote.yaml`, and its Deployment and Service in `tools/kubernetes/allremote/processes.yaml` (a cluster runs the services the mode gives it, so only a new cluster gets a container file in `tools/dockers/clusters/` and its container, Deployment and Service). `config.containers.test.js` checks that they follow the modes.
3. Add its routes to the role matrix, and its tests and the test suite registration.
4. If members read its list, write what each role sees of it in `roles.permissions.js` (its filter, the fields that a search can not use, what is removed), with its tests; a role that is not written there sees nothing of it.

### Add a relationship (a reference)

1. In the service that keeps the reference, add it to its `getReferences`: the field, the service it points to, and the projection (the fields to keep). The first reference of a service also needs `getReferences` in its config (`<service>.config.js`), instead of the empty list.
2. Subscribe it to the other service's notifications, in the `initNotifications` of the config of the other service (its process raises them), with its name and a projection that contains the fields it keeps. Write its handler (`on...Notification`) in its own file, `<service>.references.<source>.service.js`, and call it from `<service>.references.service.js`. The first reference of a service also needs `resync` (service, controller, route; every wrapper has it already; a placeholder for now, except for the schools of the users, the classes, groups and schedules of the students, the classes and schedules of the professors, and all the references of the groups and the schedules), and a new service its place in the list of `ResyncTargetsService` (`resync.targets.service.test.js` fails when one is missing).
3. Choose the mode: copy on write with notifications, or join on read. [Data modes](../README.details.md#data-modes-joins-or-notifications) explains both.
4. If the copied objects are people (students, professors) in a group or a schedule, the new place is filtered in `roles.permissions.js`: a test fills every place of people of the configuration and fails when one is not.

### Add a status

Use the constants of the owning service. Do not repeat the literal values in controllers or in the UI when a constant or helper exists.

### Add a role

1. Its name in `UsersConstants.Roles`.
2. Its routes in `config.roles.routes.json`.
3. What it sees of each list in `roles.permissions.js` (until then it sees nothing inside a school; a test lists the known roles).
4. Its pages in `ui/src/auth.js`.

## Conventions

- Validate in the service, not in the controller. Controllers only translate HTTP.
- Cross a service boundary only through a REST wrapper.
- Keep status and role values in the constants of the owning service.
- Comment boundaries and non-obvious rules with short block comments; separate flows with a comment before each group of statements.
- Put an empty line between pieces of code that do different things (after a check that returns, after a loop, before the last `return`); a call, the check of its error and the line that takes its result stay together.
- No generators (`yield`): a work on very many objects goes through them with `DbOpsUtils.enumAll` and an iterator (an empty object at the start), in a plain loop, until the answer is empty.
- Wait for an async function (`await`). Only a work that must go on after its caller is not waited for, and its call is marked, with the reason in a comment above it: `// the mail server can be slow`, then `/* no await */ UsersAuthEmailsService.send(...)`.
- Put a condition of a read in its filter, not in another parameter.
- Keep the UI thin: permissions shown in the UI come from the selected school's roles, and the API is authoritative.
- Translate visible UI text through `ui/src/translations/`.

## Placeholders

These sections will be added.

- **Sequence diagrams per flow** (login, invite, signup, role change, school year): _to be added_.
- **Deployment and operations** (configuration per environment, health checks, monitoring, backups): _to be added_.
- **Data model reference** (every collection with its fields and indexes): _to be added_.
