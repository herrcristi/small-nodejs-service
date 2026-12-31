# small-nodejs-service: detailed documentation

This is the detailed companion of the [project README](README.md). The project README explains what the project is, what it brings, and the ideas behind it. This document has the details: the domain model and access rules, the security model, the design decisions, both data modes with configuration, the sizing guide, local development, authentication, the API with examples, and a code map.

## Contents

- [How a request flows](#how-a-request-flows)
- [Domain model](#domain-model)
- [Who can see what](#who-can-see-what)
- [The Portal School](#the-portal-school)
- [Statuses, change tracking and deletion](#statuses-change-tracking-and-deletion)
- [Security model](#security-model)
- [Design principles](#design-principles)
- [Design decisions](#design-decisions)
- [Design guarantees and caveats](#design-guarantees-and-caveats)
- [Data modes: joins or notifications](#data-modes-joins-or-notifications)
- [Sizing guide](#sizing-guide)
- [Local development](#local-development)
- [Authentication](#authentication)
- [API conventions](#api-conventions)
- [Walkthrough: from a new school to a schedule](#walkthrough-from-a-new-school-to-a-schedule)
- [Services and examples](#services-and-examples)
- [Code map](#code-map)

## How a request flows

Every request goes through the same checks before it reaches a controller. The backend is authoritative: the UI hides what a user cannot do, but it never decides.

```mermaid
sequenceDiagram
  participant B as Vue UI
  participant M as Auth middleware
  participant A as Users auth service
  participant U as Users service
  participant C as Controller and service
  participant D as MongoDB
  B->>M: GET /api/v1/students (cookie and x-tenant-id)
  M->>A: validate token, method, route and tenant
  A->>U: load the user and school memberships
  U-->>A: user with schools and roles
  A->>A: is the user a member of this tenant, and does the role allow the route
  A-->>M: allowed (or 401 / 403)
  M->>C: continue with the request context
  C->>D: read or write the data of this tenant
  D-->>C: result
  C-->>B: JSON response
```

1. **Token:** the browser sends the HttpOnly cookie automatically. The token proves who the user is.
2. **Tenant:** `x-tenant-id` says which school the request is for. The user must be a member of it, with a role, and the school must not be disabled.
3. **Route and role:** `config.roles.routes.json` lists which roles may call which route. The role is the one the user has _in that school_.
4. **Context:** the controller receives the resolved user and tenant as `req._ctx`, and services use it to pick the tenant's data.

## Domain model

**Users are global, roles belong to a school membership.** A user is one identity. The list of schools they belong to, and their roles in each, is stored on the user.

| Concept                   | Scope      | What it is                                                                        |
| ------------------------- | ---------- | --------------------------------------------------------------------------------- |
| User                      | global     | A person: name, email, status, and the list of school memberships                 |
| School                    | global     | A tenant. Has a name, description, and a status (`pending`, `active`, `disabled`) |
| Admin, Professor, Student | one school | The school record of a user with that role. It points to the user                 |
| Class                     | one school | A subject, for example "Mathematics 1A"                                           |
| Location                  | one school | A room, with an address                                                           |
| Group                     | one school | A set of students                                                                 |
| Schedule                  | one school | When a class takes place: its professors, groups, students, times, and locations  |

**People and schools.** A user joins schools through memberships. Admin, professor, and student records are the school's record of a user.

```mermaid
erDiagram
  USER ||--o{ USER_SCHOOL : joins_through
  SCHOOL ||--o{ USER_SCHOOL : has_members
  USER ||--o| ADMIN : may_be
  USER ||--o| PROFESSOR : may_be
  USER ||--o| STUDENT : may_be
```

**What a school holds.** Four kinds of records belong to a school.

```mermaid
erDiagram
  SCHOOL ||--o{ SCHOOL_CLASS : contains
  SCHOOL ||--o{ LOCATION : contains
  SCHOOL ||--o{ STUDENT_GROUP : contains
  SCHOOL ||--o{ SCHEDULE : contains
```

**A schedule.** It points to a class, professors, groups, and students, and has time slots that each point to a location. A group points to its students.

```mermaid
erDiagram
  SCHEDULE }o--|| SCHOOL_CLASS : for_class
  SCHEDULE }o--o{ PROFESSOR : taught_by
  SCHEDULE }o--o{ STUDENT_GROUP : for_groups
  SCHEDULE }o--o{ STUDENT : attended_by
  SCHEDULE ||--o{ SCHEDULE_TIME : has_times
  SCHEDULE_TIME }o--|| LOCATION : held_at
  STUDENT_GROUP }o--o{ STUDENT : has_members
```

`USER_SCHOOL` and `SCHEDULE_TIME` are not collections: they are the school memberships stored inside the user, and the list of times stored inside the schedule. `SCHOOL_CLASS` and `STUDENT_GROUP` are the class and group records. The diagrams do not call them `CLASS` or `GROUP` because `CLASS` is a reserved word in Mermaid's ER diagrams and stops GitHub from rendering them.

### Memberships and roles

This is what the user record looks like. The same person is `admin` in one school and `professor` and `student` in another:

```jsonc
{
  "id": "user-1",
  "email": "ada@example.test",
  "name": "Ada Lovelace",
  "schools": [
    { "id": "school-north", "name": "North School", "status": "active", "roles": ["admin"] },
    { "id": "school-south", "name": "South School", "status": "active", "roles": ["professor", "student"] }
  ]
}
```

After login the UI shows the active schools. The school the user picks becomes `x-tenant-id`, and from then on only the roles of that school count.

| Role           | Where             | What it can do                                                                                                                                    |
| -------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`        | a school          | Everything inside the school: manage classes, locations, groups, schedules, admins, professors, and students; invite users; manage the own school (disable it with its current password; it can not delete it) |
| `professor`    | a school          | Read the school data: classes, locations, the schedules where it is a professor and their groups, their students, and all the professors          |
| `student`      | a school          | Read the school data it attends: classes, locations, its groups and schedules, and the professors of its schedules                                |
| `portal-admin` | the Portal School | Runs the portal: creates schools and manages the other portal admins (next section)                                                               |

**What a member sees of its school** (the roles permissions). `config.roles.routes.json` allows a route; what the route shows is decided in one file, `src/services/roles.permissions.js`, by the roles of the caller in the school of the request. Today:

| Role           | `students`                                              | `professors`                               | `groups`              | `schedules`                                      | Inside a group or a schedule                                                                                 |
| -------------- | ------------------------------------------------------- | ------------------------------------------ | --------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `admin`        | all                                                     | all                                        | all                   | all                                              | everything                                                                                                   |
| `professor`    | of its schedules, and of the groups of its schedules    | all, with their emails                     | of its schedules      | where it is a professor                          | everything, with the emails                                                                                  |
| `student`      | only itself                                             | of its schedules, without their emails     | where it is a student | where it, or one of its groups, is               | the professors without their emails; the other students by the school setting `classmates`, without emails   |
| `portal-admin` | none                                                    | none                                       | none                  | none                                             | none                                                                                                         |

Each list has its own object in `roles.permissions.js` (`Students`, `Professors`, `Groups`, `Schedules`), with the same three functions:

- **`getFilter`**: the filter of the objects that the caller sees, added to the filter of the request. A professor's students and groups need one read of its schedules: their ids and the ids of their groups (the students have both, `schedules.id` and `groups.id`). A student's professors come from its own record: the schedules where it is added and its groups, then one read of the schedules with one of these ids or one of these groups, for the ids of their professors. Everything else is a filter on the read that is done anyway.
- **`getHiddenFields`**: the fields that a search or a sort can not use, since they would tell what is not seen (who is in a group, an email). Such a request is refused (`400`).
- **`filterValues`**: what is removed from the answer (`RolesPermissions.filterAllowedValues`): the emails of the others for a student, and the other students when the school setting `classmates` is `hide`. The current user always sees itself. The setting is read once, only when the answer has students. A schedule has only the students that were added to it: the students of its groups are read with the groups, so a student sees them only for its own groups.

- A member with several roles sees what each of them sees: a professor that is also a student sees everything in the schedules where it is a professor and in their groups, and what a student sees in the others (one more read of its schedules tells which groups are of them).
- A group or a schedule that the caller does not see answers `404` (as one that does not exist). A call of another service is not restricted.
- The login and `GET /users-auth/me` answer, with each school, the fields that the UI does not show in each place of people (`hideFields`, for example `{ "groups.students": ["user.email"] }`).

To add a role: its name in `UsersConstants.Roles`, its routes in `config.roles.routes.json`, what it sees in each list of `roles.permissions.js` (until then it sees nothing of a school), and its pages in `ui/src/auth.js`.

On top of the role, some routes use the special rule **current user**: any member can work with **their own** user record (and read their own student or professor record: its classes are changed by an admin), because the id in the path must match the logged-in user (with the services in several processes too: users-auth compares the path of the request of the user, not the one of the call that asks for the check). This is how a student edits their own profile without being an admin. The current user routes also work **without a school**: a user whose roles were all removed logs in to the school selection, which says that it is not a member of any school, and can still change its profile, its email and its password, or delete its account. Such a route uses the selected school only if the user is a member of it; otherwise the school of the request is ignored.

Admins add and remove people **by their roles**: a school admin adds a role with an invitation and removes it with `PATCH /users-auth/school/user/:uid` (or the delete of the person on its page), and a portal admin does the same for the admins of a school and for the portal admins. This changes only the roles of the user in that school; the account and the other schools are not touched. Only the user changes its own email.

The exact routes of each role are in `src/services/config.roles.routes.json`. A route not listed for a role is refused (`403`). A school the user can not use (not a member of it, or the school is disabled) answers `403` with `code: "school-unavailable"`: the session goes on, and the UI forgets the school and shows the school selection. `401` is only for a missing or ended session (the UI shows the login).

## Who can see what

The access model is built around the idea that **everybody sees the minimum they need**.

| Who          | Sees                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal admin | The list of schools, the admins of each school, the portal admins, all the users (name, email and status only, not their schools), the global events (logins and password changes, which belong to no school), and the jobs of the Portal School (the emails a portal admin asked for, also for the admins of a school, and the password resets). **Nothing inside a school**: not its students, groups, classes, locations, schedules, or events. A portal admin is not a member of the schools, so a request for a school's data with that school as tenant is refused |
| School admin | Everything inside their own school, and nothing of any other school                                                                                                                                                                                                                                                                                                                                                                       |
| Professor    | The school data they need to teach: classes, locations, the schedules where they teach and their groups (with their students and the emails), the students of these schedules, and all the professors                                                                                                                                                                                                                                     |
| Student      | The school data they need to attend: classes, locations, their own groups and schedules, the professors of these schedules (without emails), and the other students only when the school allows it (never their emails)                                                                                                                                                                                                                   |
| Any member   | Their own profile (`current-user` rule)                                                                                                                                                                                                                                                                                                                                                                                                   |

> **Design intent.** A student sees only minimal details and mostly nothing about other students, and a professor sees the list of their own students. The exact permissions are in the table of [the roles](#memberships-and-roles) above.

## The Portal School

The portal needs somewhere to keep its own administrators. Instead of a special case, that place is **a school like the others**: the Portal School.

- Users select it after login, like any other school.
- Inviting a user to it makes that user a **portal admin** (the `portal-admin` role).
- Its id is configured only on the backend (`SMALL_API_PORTAL_SCHOOL_ID`). It is never part of the UI source.
- It always stays active, it cannot be deleted, and it is **not** listed with the managed schools.

Two rules keep it separate from the normal schools, and the backend enforces both:

1. `portal-admin` can only be given on the Portal School.
2. Nothing but `portal-admin` can be given on the Portal School.

```mermaid
flowchart TD
  start["Startup"] --> school["Create the Portal School if it is missing"]
  school --> any{"Is there an active portal admin?"}
  any -->|"no, and SMALL_API_PORTAL_ADMIN_EMAIL is set"| invite["Invite that email as portal admin"]
  any -->|"yes"| ready["Ready"]
  invite --> mail["The user gets the password setup email"]
  mail --> login["Portal admin logs in and selects the Portal School"]
  ready --> login
  login --> manage["Manage the portal"]
  manage --> a["Create schools (signup)"]
  manage --> b["Edit schools"]
  manage --> c["Invite portal admins"]
  manage --> d["List and remove portal admins"]
```

| Action                      | Route                                                          | Who can do it                                                                                         |
| --------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Create a school             | `POST /users-auth/signup`                                      | Portal admin: the signup of a school creates the school and invites its first admin (it signs no user up) |
| List managed schools        | `GET /schools`                                                 | Portal admin                                                                                          |
| Edit a school               | `PUT` or `PATCH /schools/:id`                                  | Portal admin; a school admin for their own school (to disable it, with its current password: `{ ..., password }`) |
| Delete a school             | `DELETE /schools/:id`                                          | Portal admin only. Everything of the school is removed (see below)                                    |
| Invite a portal admin       | `POST /users-auth/invite` with role `portal-admin`             | Portal admin                                                                                          |
| List portal admins          | `GET /users/portal-admins`                                     | Portal admin                                                                                          |
| List the admins of a school | `GET /users/school-admins/:schoolId`                           | Portal admin: the users that have the `admin` role in that school now. Inside the school, its admins list `GET /admins`: the admin records of the school, with the traces of the removed ones |
| Remove a portal admin       | `PATCH /users-auth/school/user/:uid` (remove the role)         | Portal admin, also for their own role                                                                 |
| Invite an admin of a school | `POST /users-auth/invite` with `school.id` and role `admin`    | Portal admin; a school admin invites into their own school without `school.id`                        |
| Remove an admin of a school | `DELETE /users/school-admins/:schoolId/:id` (removes the role) | Portal admin. All the admins of a school can be removed; a new one can be invited                     |
| List all users              | `GET /users`                                                   | Portal admin (name, email, status)                                                                    |
| Change the name of a user   | `PUT` or `PATCH /users/:id`                                    | The user; a school admin for its members; a portal admin (the name only)                              |
| Change the status of a user | `PUT` or `PATCH /users/:id/status`                             | Portal admin (not for their own account). `pending` -> `active` / `disabled`, never back to `pending` |
| Read the global events      | `GET /events/global`, `GET /events/global/:id`                 | Portal admin. The events of a school (`GET /events`) are read by its admins                           |
| Resync the references of a school, or of all the schools | `POST /resync/:id`, `POST /resync` | Portal admin only, with the Portal School selected. See [Notifications that could not be delivered](#notifications-that-could-not-be-delivered) |
| Read and cancel the jobs of the Portal School | `GET /jobs`, `GET /jobs/:id`, `PUT` or `PATCH /jobs/:id/state` | Portal admin, with the Portal School selected. The jobs of a school are read and cancelled by its admins, with the same routes |

A portal admin can remove another portal admin and also their own role, and a school can be left without admins: a portal admin can invite a new one at any time. Removing the role keeps the user account.

**The first portal admin.** Set `SMALL_API_PORTAL_ADMIN_EMAIL` and the start invites that address through the normal invite flow. The person receives the password setup email, so no password is ever stored in the configuration. It does nothing while an active portal admin exists, so it is safe on every restart; when there is none (never used, all removed, or only disabled ones), every start invites the configured address again, with a new setup link. If the email can not be sent, the log says so and names the mail settings. There is deliberately no public portal-admin signup.

In the UI, the Schools page has two lists: the **portal admins** and the **managed schools**. The Portal School itself is not shown, because it is always the same: the portal admins list has a **+** to invite a new portal admin and a delete action to remove one. Each managed school can be expanded to show its admins.

## Statuses, change tracking and deletion

### Status controls what is in use

Records that can be switched on and off carry a `status`: `pending`, `active`, `disabled`. It is used to **control what is current without deleting anything**. A typical use is a school year: every year the school creates new groups and schedules and sets the old ones to `disabled`. The old data stays for history and reports, and the lists, selectors, and schedules of the new year only show what is active.

| Record                           | Statuses                                                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| School                           | `pending` until its first admin logs in, then `active`; `disabled` hides it from the tenant selector and blocks access (for its admins too: only a portal admin makes it active again) |
| User                             | `pending` until the first login, then `active`; `disabled` blocks login (a deleted account is deleted)                 |
| Class, location, group, schedule | `pending`, `active`, `disabled` (default `pending` on creation)                                                        |
| Admin, professor, student record | its referenced user (`user.status`): the user's status while it has the role; `removed` or `deleted` for a trace       |

**Pending records expire.** A pending user (an invitation that was not used) and a pending school (a signup that was not followed by a login) are removed `SMALL_API_PENDING_EXPIRES_IN` seconds after they were created (72 hours by default, as long as the invitation link). The users and schools services check every hour, or as often as the expiry when it is shorter (with `600`, every 10 minutes), starting one interval after the start; the start logs the expiry and the interval in use; a MongoDB TTL index is not used, because it would delete without the events and the notifications that clean the other services. The removals are in the events of the Portal School, done by the user `cleanup pending` (the events of the start are done by `setup`, and those of a public form, like a password reset, by `anonymous`: an event always names who did it). A pending portal admin expires too: while no portal admin is active, every start invites the configured one again.

### Every record tracks its changes

Every document in the database has:

| Field                   | Meaning                                                     |
| ----------------------- | ----------------------------------------------------------- |
| `createdTimestamp`      | when the record was created                                 |
| `lastModifiedTimestamp` | when it was last changed                                    |
| `modifiedCount`         | a counter, starts at `1` and is incremented on every change |

The counter is how a consumer can tell **which version of a record it has seen**. It is the basis for ordering asynchronous updates: services update each other's referenced objects through notifications, and the order in which two changes arrive is not guaranteed, so a referenced object that carries a counter can be compared with the change that arrives.

### Deleting a user keeps the traces

A user can delete their own account (the profile page, `DELETE /users-auth` with its current password: `{ password }`; a wrong one answers `409` and deletes nothing). The account is deleted: the user record, its login, its sessions and its links. Each school decides what happens to the records the person leaves.

The person's **traces stay in the schools** (by default): the admin, professor, and student records, with their entries in groups and schedules, and the events that name them, remain; their referenced user is marked `deleted` (`user.status`). History such as who taught a class or attended a schedule is not rewritten. An admin removes a person from their school by removing the role, which does not delete the account; the record stays, its referenced user marked `removed`. A person who never logged in (pending) leaves nothing.

Two kinds of schools show why this is a setting:

- **A university keeps the traces.** A student is part of new groups and new schedules every year, with new professors, classes that end, and grades. When a student or a professor leaves, the past groups, schedules, and grades must still show who was there.
- **A sports gym deletes them.** Someone joins a training group and a schedule; when they leave, nothing about them is needed anymore: the record is deleted, with its entries in the groups and the schedules.

Each school chooses on its **Settings** page (`GET|PUT /schools/:id/settings`, its admins: one line with the current choice, changed in a dialog with a checkbox) what happens to a removed person:

| Setting `removedMembers` | What happens to the admin, professor, or student record                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keep` (default)         | kept, its referenced user marked `removed` (role removed) or `deleted` (account deleted); it stays in the lists, groups and schedules. Deleting it from its list removes it  |
| `delete`                 | deleted, and removed from its groups and schedules (the notifications follow). Nothing is kept; it can not be undone                                                         |

**Rejoining.** A deleted user invited again is a new user, with a new id, like any other. The invite is the only way into a school, so it links the person to its traces there, once: before the user gets its role, the school's admin, professor, and student records of a deleted account with the same email take the id of the user (where they are referenced, in the groups and the schedules, the id follows), whatever the role of the invite. A trace stays `deleted` until its user has that role again and is active: the role given again makes its record active again at the first login (or at once, when the user is already active in another school), and the others stay traces (for example the professor record stays `deleted`). An invitation that is not used in time removes the user again, and the traces stay `deleted`.

**Emails.** An email of the same kind (an invitation, a setup link, a reset link) is sent to a person at most once a minute: a repeated click or a flood of the public form sends nothing more, and the link sent first stays the valid one. The emails are sent without waiting for the mail server; a failed delivery is logged, and inviting again later sends it again. Each email has a [job](#jobs), so the Jobs page shows if the mail server accepted it, and who asked for it. The job of an email that an admin of a school asked for is in the school, for its admins. The job of an email that a portal admin asked for (the first admin of a new school, another admin of a school) is in the Portal School, so the portal admin sees when it failed: a new school has no admin yet who could see it. The job of a password reset is in the Portal School too: the form is public, no school is known, and the admins of a school do not see who forgot a password. The form answers at once, the same for every address, and the work is done after the answer: neither the answer nor its time tells if an account exists, and a failure is only logged.

**No accidental delete.** In the UI the delete buttons of a list are hidden until its "Show delete" icon is chosen (in the header of the actions column, or next to the "+" of an inner list), the profile shows "Delete my account" only after "Show delete", below the profile, and the Settings page shows "Disable the school" only after "Show disable"; every delete (and the disable) is then confirmed.

## Security model

Security is the first design constraint, not a layer added at the end. The model is **zero trust**: no request is trusted because of where it comes from, what the UI shows, or what an earlier request proved.

### Layers

| Layer              | What it does                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport          | CORS allow-list with credentials, security headers, HTTPS redirect in production, an `Origin` check that blocks cross-site requests (CSRF)                                                                                                                                                                                                                                                                           |
| Authentication     | A signed and encrypted token in an **HttpOnly cookie**. The browser sends it; JavaScript cannot read it, and the UI does not store it. Login is rate limited                                                                                                                                                                                                                                                         |
| Authorization      | Every request, on every route: token, then the user's membership of the tenant in `x-tenant-id`, then the role's permission for the route in `config.roles.routes.json`. The check is repeated on every call, never cached in the client. What the role sees inside the school (the lists, the people inside a group or a schedule, the emails) is decided in `src/services/roles.permissions.js`, on the read itself |
| Tenant isolation   | Each school's data lives in its own collections, selected from the tenant in the verified context, not from anything the client chooses freely                                                                                                                                                                                                                                                                       |
| Service to service | Services call each other through REST wrappers. Between processes a call carries a signed service token, the request context, and the API URL as `Origin`; a route takes the token instead of a cookie. Internal routes are never part of the public API                                                                                                                                                             |
| Input              | Every body is validated with Joi; unknown fields are rejected; list filters accept only the fields a service declares; query operators such as `$where` are refused                                                                                                                                                                                                                                                  |
| Errors             | In production responses carry no stack traces                                                                                                                                                                                                                                                                                                                                                                        |
| UI                 | Permission checks in the UI only hide and guard for convenience; the API decides. No `v-html`, no token in storage                                                                                                                                                                                                                                                                                                   |

### Rules about people

- **Only admins invite.** A school admin invites into their own school. A portal admin invites portal admins. There is no public signup: a school is created by a portal admin, who invites its first admin.
- **Roles belong to a school membership**, not to the user. `portal-admin` exists only on the Portal School, and nothing else can be given there. These two rules are checked when inviting and when changing roles.
- **A portal admin cannot see school details** (see [Who can see what](#who-can-see-what)).
- **A person changes only its own profile.** Its own student or professor record is read-only for it: an admin changes its classes, and the record follows the roles.
- **A student sees what concerns it, never the email of another person** (see [what a member sees of its school](#memberships-and-roles)).
- **Admins cannot remove their own admin role**, which is meant to keep a school from ending up without an admin.
- **The Portal School's id is backend configuration only.** It is never part of the UI source or its environment.
- **No anonymous bootstrap.** The first portal admin comes from an environment variable at startup, through the normal invite flow, so no password is configured anywhere.

### Checks that were run and held

Independent security, adversarial, flow, concurrency, and scalability reviews were run against the project. Behaviour that was attacked and held:

- A student or professor was refused on all 20 admin and portal routes tried.
- An admin of school A using the tenant of school B, a portal admin using a normal school as tenant, and missing, garbage, lower-case, or duplicated `x-tenant-id` values were all refused.
- A school admin cannot invite into the Portal School or grant or remove `portal-admin`. The Portal School cannot be disabled, set to pending, or deleted through any route, and it is not in the managed schools list.
- The route matrix matches the registered routers exactly, and route-order shadowing (for example `/users/portal-admins` against `/users/:id`) is handled.
- The internal routes answer `404` when the services run in one process (`SMALL_API_INTERNAL_ROUTES` is not `true`: they do not exist from outside), and `401` without a valid service token when the services run in separate processes.
- Path tricks (case changes, double or trailing slashes, encoded characters, HEAD and OPTIONS) never allowed a forbidden action.
- Operators and unknown fields in queries and bodies are rejected on public routes.
- A student or a professor cannot change or delete its own student or professor record (`403`).
- A student never got the email of another person, in a list, a group or a schedule, by a projection, a search or a sort; a search or a sort by what it does not see is refused.
- A service token works for one method and one path, once, for a short time; a session forged with the example secret is refused.

## Design principles

| Principle                | What it means                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant context           | Tenant requests carry the school in `x-tenant-id`. The middleware checks the membership once; services receive the resolved context and use it to pick the tenant's data                                                                                                                                                                                                                                                                                                                                                        |
| Authorization in the API | `config.roles.routes.json` maps routes to roles. The UI hides and guards for convenience only                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Layers                   | Router (routes) → controller (HTTP) → service (validation and rules) → database module (collections and indexes). Other services are reached through `src/services/rest/` wrappers                                                                                                                                                                                                                                                                                                                                              |
| Shared helpers           | Joi schemas for input, `RestApiUtils` for list filters, `DbOpsUtils` for MongoDB, reference utilities for related records                                                                                                                                                                                                                                                                                                                                                                                                       |
| Events and notifications | A successful change made through a public route raises an event, which names who did it, and a notification. Subscribers update their referenced objects. Notification routes are internal. See [Data modes](#data-modes-joins-or-notifications)                                                                                                                                                                                                                                                                                |
| Internal calls           | Services call each other through `RestCommsUtils`: a direct call in the same process, or a REST call with a service token (an internal route, or a public one: the token replaces the cookie); the options of a read (the primary) go with the call. A call that did not reach the service is tried again with a backoff, and so is a read, a put or a notification whose connection closed before the answer or that a proxy answered `502` / `504`, and a notification whose handler failed; a `503` (overloaded) never is. A list is read in chunks of 10,000, each one after the last id of the previous one |
| Status lifecycle         | `pending`, `active`, `disabled`. The first login activates a pending user and school, also a refresh of the session (`GET /users-auth/me`) for a school added after the login; neither goes back to `pending`. The tenant selector offers only active schools                                                                                                                                                                                                                                                                   |
| Translations and email   | Response fields are translated by the translation utilities. Strings and email templates are in `src/translations/`                                                                                                                                                                                                                                                                                                                                                                                                             |
| Cookie authentication    | The browser sends the HttpOnly cookie. Never put the token into a JavaScript `Authorization` header                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Transport and abuse      | CORS allow-list with credentials, security headers, and only HTTPS in production: the protocol comes from the trusted proxy (`SMALL_API_TRUST_PROXY`, required), a read over HTTP is redirected to the host of `SMALL_API_URL` (never the `Host` the client sent), a change over HTTP is refused (`400`). The failed logins of an account are limited, 5 from one address and 20 from all of them in 15 minutes (`SMALL_API_RATE_LIMIT_*`, outside debug mode); a successful login and a server error are not counted; a call of another service is not limited and may use HTTP inside the network. The answers do not name the framework (no `X-Powered-By`) |
| Password policy          | At least eight characters with uppercase, lowercase, a digit, and a special character. Changing the password or the email, deleting the account, or disabling the own school needs the current password. A wrong one answers `409` ("The current password is not correct"), not `401`: the session is valid and stays                                                                                                                                                                                                                                                                                                                                                                            |
| Tests                    | Mocha with Sinon stubs, one suite per service in `src/test/test/`. Database-backed tests are separate (`npm run testdb`)                                                                                                                                                                                                                                                                                                                                                                                                        |

## Design decisions

| Decision                                                              | Why                                                                                                                                                                                                                   | What it costs                                                                                              |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Every school is a tenant, including the Portal School**             | One access model for everything: the portal admin is just a membership with a special role, not a separate login system                                                                                               | Two small invariants to enforce (`portal-admin` only on the Portal School, nothing else there)             |
| **Users are global; roles live on the school membership**             | One person can be a professor in one school and a student in another                                                                                                                                                  | The user record carries a list of memberships that must be kept current                                    |
| **References are embedded in the document** (the fields a list shows) | List requests are one read of one collection. The referenced objects can be filtered and sorted in the database, for example by `user.name`                                                                           | Writes do more work, and referenced objects must be kept current                                           |
| **Two data modes, chosen per reference**                              | Read-heavy data is embedded; data that changes as often as it is read is joined                                                                                                                                       | Two code paths to understand; see [Data modes](#data-modes-joins-or-notifications)                         |
| **Synchronous notifications**                                         | Simple, ordered by the call, no extra infrastructure: a direct call in one process, a REST call to the process of the subscriber otherwise. `broadcast` and `consume` are the placeholders of a durable, asynchronous delivery (not implemented yet: they do nothing) | A failed delivery is tried again a few times, then logged, so referenced objects are eventually consistent |
| **Services run in one process or many**                               | The same code uses direct local calls in one process and REST between processes: one process (`npm start`), 5 (`npm run clusters`) or one for each service (`npm run allremote`). Start simple, split later           | The REST wrappers are the only allowed way to cross a service boundary                                     |
| **Per-school collections**                                            | Isolation by construction, and a school's data is easy to find and remove                                                                                                                                             | About 8 collections and 35 indexes per school; it cannot be sharded by tenant as is                        |
| **Statuses instead of deleting**                                      | Yearly archiving, history, and reversible changes                                                                                                                                                                     | Lists must filter by status                                                                                |
| **Only admins invite, no public signup**                              | Closed system for schools: nobody joins unless a responsible person adds them                                                                                                                                         | An admin must always exist (see the rules about people)                                                    |
| **HttpOnly cookie, not a token in JavaScript**                        | A script injected into the page cannot steal the session                                                                                                                                                              | Needs correct CORS and cookie settings when the UI and API are on different origins                        |
| **Not a queue for every call**                                        | Login and token checks are latency-sensitive and cost the same CPU in any design; a job per call adds writes, polling, and a hot collection                                                                           | Background work is queued instead (see [Sizing guide](#sizing-guide))                                      |
| **A deleted user leaves traces**                                      | School history stays correct                                                                                                                                                                                          | Person records stay, marked `deleted`                                                                      |

## Design guarantees and caveats

Each guarantee, with the check that proves it, is listed in [README.design-invariants.md](README.design-invariants.md).

### Guarantees

What the design promises and what has been checked to hold, by attacking it and by tracing the code. These are the promises later changes must keep.

| Area              | Guarantee                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenants           | A person reaches a school's data only as a member of that school, with a role the route allows. A request with another school's tenant is refused                                                                                                                                                                                                                                                                 |
| Routes            | Every public route is in the role matrix or in the short public list, and the matrix has no entry without a route. An unknown route and method pair is denied (a path without a route answers `404`, in JSON). A specific route is never handled as a parameter route, and the authorization check runs once per request                                                                                                                                          |
| The portal        | A portal admin sees the list of schools, the admins of each school, the portal admins, all the users (without their schools), the global events and the jobs of the Portal School, and nothing inside a school                                                                                                                                                                                                                                   |
| Roles             | `portal-admin` can be given only on the Portal School, and nothing else can be given there. A school admin cannot remove their own admin role; a portal admin can, and the configured portal admin is invited again at the next start when none is active                                                                                                                                                         |
| Invitations       | Only admins invite. There is no public signup                                                                                                                                                                                                                                                                                                                                                                     |
| The Portal School | It cannot be disabled, set to pending, or deleted through any route, it is not in the managed schools list, and its id never reaches the UI                                                                                                                                                                                                                                                                       |
| Statuses          | A disabled or deleted user is refused at login and on every request. A disabled school is refused as a tenant and is never re-enabled by a login or a refresh. The status of a deleted account is never changed by a portal admin, and no role is added to it without a new invitation                                                                                                                            |
| Schools           | Only a portal admin deletes a school, and nothing of it is left (its collections, the users invited only to it); its admin disables it only with its current password, and only a portal admin makes it active again |
| Session           | The token lives only in an HttpOnly cookie, never in a response body or in UI storage. Cross-site requests are rejected. Production errors carry no stack traces                                                                                                                                                                                                                                                  |
| Internal calls    | Internal routes need a valid service token; a missing, wrong, session, or old token is refused. On a public route a valid service token replaces the cookie. The token carries the options of the read of the calling service, so only a service can ask the primary                                                                                                                                              |
| Input             | Bodies are validated against a schema, unknown fields are rejected, list filters accept only declared fields, query operators are refused, and the page size is capped                                                                                                                                                                                                                                            |
| Change tracking   | Every record has `createdTimestamp`, `lastModifiedTimestamp`, and a `modifiedCount` incremented on every change                                                                                                                                                                                                                                                                                                   |
| References        | When a record changes, it is updated where other services reference it, and where those objects are referenced in turn. A referenced object is updated only when it is older than the change (`modifiedCount`, and `createdTimestamp` for a record created again with the same id; the write checks it too), so a late, repeated, or racing notification, or one that comes back through a cycle, changes nothing |
| Reads             | A request sees its own writes: the object of a write is its answer, never read again. The reads that decide a write (after a write that returns no object, in a notification, of a reference, a login, an invite, a role change) ask the primary. A request that changes data is authorized on the primary; a read request with the session and the user of the cache ([The cache](#the-cache)), and a refusal there is checked on the primary                          |
| People            | Removing a role touches only that school's record. Deleting a user keeps the school records and events, their referenced user marked deleted, unless the school chose to delete them. Only the user changes its email                                                                                                                                                                                             |
| Concurrency       | Two concurrent requests do not create two users, two auth records, or two Portal Schools, and two concurrent role grants do not create two memberships or a duplicate role (the unique indexes must exist)                                                                                                                                                                                                        |
| Startup           | The Portal School is created once; a restart changes nothing. A bad configuration (a Portal School id that is not a UUID, an invalid first-admin email, a Portal School that is not active) stops the start with a clear message                                                                                                                                                                                  |
| Cost              | Nothing in the request path fans out without a bound. Notification delivery is one update per changed record and reference                                                                                                                                                                                                                                                                                        |
| Database          | A request waits a bounded time for a database connection (30 seconds by default) and a database call runs a bounded time (30 seconds by default, then the database stops it); after either it answers `503`. Each process opens a bounded number of connections to each member of the replica set (16 by default). All three are set with `SMALL_API_DATABASE_LIMITS`                                             |
| The UI            | An action sends one call, also on a double click. A dialog stays open until its call answers: its save button and the button that opened it are disabled, with a spinner when the call takes longer than 300 ms. A failed save keeps what was typed and the snackbar tells why; a save that passed closes the dialog. A list or a details panel shows only the answer of its latest call, and a refused request shows its reason                                                              |

### Caveats

Limits that are part of the design. They are written here so that nobody is surprised.

| Caveat                                                                                                                                                                                                                                                                                                                   | Why                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Referenced objects are eventually consistent** (data mode 2). A read right after a change can show the old value until the notification is processed                                                                                                                                                                   | Embedding trades a cheap read for a slightly late referenced object. Ordering the updates narrows the gap but cannot remove it                  |
| **A password login costs tens of milliseconds of CPU, on purpose.** A very large login wave needs a lot of cores in any design                                                                                                                                                                                           | Slow hashing is the protection if the hashes are ever stolen. Refresh tokens, a waiting room, and sizing reduce the cost; they do not remove it |
| **Each school has its own collections and indexes** (about 62 tables per school). One database can only grow so far, and it cannot be sharded by tenant                                                                                                                                                                  | Isolation by construction is a design decision. Another storage model would be needed to change it                                              |
| **No job queue for every call.** Only background work (notification fan-out, email, audit events, bulk work) is meant to be queued                                                                                                                                                                                       | Login and reads are latency-sensitive. A job per call adds writes, polling, and a hot collection                                                |
| **The account status is global.** An admin of another school can still invite a disabled account into their school; that person cannot log in                                                                                                                                                                            | The account belongs to the person, the membership to the school                                                                                 |
| **School names that differ only by letter case are different schools** (the spaces around a name are removed); the Portal School is never renamed                                                                                                                                                                        | Not normalised on purpose                                                                                                                       |
| **Notification delivery runs inside the request** (a direct call, or a REST call to the process of the subscriber), until the asynchronous delivery is built on the existing `broadcast` and `consume` seams. A failed delivery is tried again a few times (never when the subscriber is overloaded: `503`), then logged | Simple, and ordered by the call                                                                                                                 |
| **Tests run without a real database.** What depends on a real replica set (reads from secondaries, write concerns, duplicate-key errors) is covered by the functional suite, which needs MongoDB                                                                                                                         | A database is usually not available in development or review environments                                                                       |
| **It is an academic project.** Monitor it in production and size it for the load                                                                                                                                                                                                                                         | See the project README                                                                                                                          |
| **The development tools have known advisories** (the Vue CLI build of the UI, `mocha` and `nyc`). They run only on the machines that build or test; the deployed code has none. The UI build stays on Vue CLI |
| **An existing user is added to a school by its admin without an accept step.** The user gets the role at once and the invitation email tells it |

## Data modes: joins or notifications

### The problem

Records point to each other. A schedule points to a class, professors, groups, and students. When the UI lists schedules it shows the _names_ of those things, not just their ids. Where do the names come from?

```jsonc
// what the list must show
{ "name": "Mathematics 1A - Monday", "class": "Mathematics 1A", "professor": "Ada Lovelace" }
```

There are two answers, and the project supports both. They use the same `references` declaration in each service, and you pick one per reference.

```mermaid
flowchart LR
  subgraph m1 [Mode 1 - joins on read]
    direction LR
    g1["GET /schedules"] --> s1["Schedules service"]
    s1 --> db1[("schedules: ids only")]
    s1 -.->|"look up names on every read"| o1["Classes and Professors services"]
  end
  subgraph m2 [Mode 2 - notifications]
    direction LR
    g2["GET /schedules"] --> s2["Schedules service"]
    s2 --> db2[("schedules: ids and embedded names")]
    o2["Classes and Professors services"] -.->|"update the referenced objects when a name changes"| db2
  end
```

|                        | Mode 1: joins on read (classical)                      | Mode 2: notifications (read-optimized)                                                |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Stored in the document | only the ids of the referenced records                 | the ids **plus a few fields** of the referenced record (for example `name`, `status`) |
| Work done by a `GET`   | extra lookups to fill in the references, on every read | none: one read of one collection                                                      |
| Work done by a change  | none: only the changed record is written               | the owner raises a notification and the subscribers update their referenced objects   |
| Freshness              | always current                                         | current once the notification has been processed (see the caveats)                    |
| Duplicated data        | none                                                   | yes, limited to the declared projection                                               |
| Filter and sort on it  | not in the database                                    | yes, it is a stored field                                                             |
| Best when              | the data changes often, or reads are rare              | the data changes rarely and the system is optimized for `GET`                         |

**Rule of thumb:** mode 2 pays on the write so that every read is cheap. A class name is read thousands of times for each rename, so embed it. Something that changes about as often as it is read should be joined.

> **Illustrative numbers.** A school shows its schedule list 2,000 times a day, each list needs a class and a professor name, and one class is renamed per day. Mode 1 makes about 4,000 extra lookups a day. Mode 2 makes a few `updateMany` writes when the class is renamed, and no extra lookups.

### Mode 1: joins on read

Documents hold only ids. The read path fills in the references in bulk: **one lookup per reference field for the whole page of results**, not one per row.

```mermaid
sequenceDiagram
  participant UI as Vue UI
  participant S as Schedules service
  participant DB as schedules collection
  participant C as Classes service
  participant P as Professors service
  UI->>S: GET /schedules
  S->>DB: find the page of schedules
  DB-->>S: schedules with ids only
  S->>C: getAllByIDs for the class ids
  C-->>S: id, name, status
  S->>P: getAllByIDs for the professor ids
  P-->>S: id, name, user
  S-->>UI: schedules with class and professors filled in
```

```jsonc
// stored in the schedules collection: ids only
{ "id": "sch-1", "name": "Mathematics 1A - Monday", "class": { "id": "class-1" }, "professors": [{ "id": "prof-1" }] }

// returned by GET, after the lookups
{
  "id": "sch-1",
  "name": "Mathematics 1A - Monday",
  "class": { "id": "class-1", "name": "Mathematics 1A", "status": "active" },
  "professors": [{ "id": "prof-1", "name": "Ada Lovelace" }],
}
```

**What you get:** renaming the class touches only the `classes` collection, and the next `GET /schedules` already shows the new name. Nothing is duplicated and nothing can become stale.

**What it costs:**

- Every `GET /schedules` also queries the classes, professors, groups, students, and locations services, so its speed depends on all of them.
- The database cannot filter or sort on a field it does not store. Today `GET /students` can be sorted by `user.name` and filtered by `classes.name` because those referenced objects are stored in the student document. In mode 1 such a query would have to be resolved in the service, or dropped.

> **Current state.** The shipped services are wired for mode 2. Mode 1 uses the same building blocks (the `references` configuration and `ReferencesUtils.populateReferences`), but the call has to move from the write path to the read path of a service. There is no global switch yet. For a service that should use mode 1:
>
> 1. Do not call `ReferencesUtils.populateReferences({ ...config, fillReferences: true }, ...)` in `post`, `put`, and `patch`, so only ids are stored.
> 2. Call it on the results of `getAll` and `getOne` (and on the values returned by the write calls, if the response must be expanded):
>
>    ```js
>    const r = await Public.getAll(filter, _ctx);
>    await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, r.value, _ctx);
>    ```
>
> 3. Do not subscribe the service to the notifications of the other one (the `initNotifications` of the config of the other service, `src/services/<service>/<service>.config.js`), because there are no referenced objects to maintain.

### Mode 2: notifications

The referenced data is **embedded in the referring document when it is written**, and kept current by notifications. A `GET` does no joins at all.

This is what happens when a class is renamed:

```mermaid
sequenceDiagram
  participant UI as Vue UI
  participant C as Classes service
  participant CDB as classes collection
  participant S as Schedules service
  participant SDB as schedules collection
  UI->>C: PUT /classes/class-1 with the new name
  C->>CDB: save the class
  C->>C: raise a modified notification (id, name, status, credits...)
  C->>S: notification to every subscriber
  S->>SDB: updateMany, every schedule whose class id is class-1
  SDB-->>S: referenced objects updated
  C-->>UI: 200 OK
```

And this is a read afterwards: one collection, no lookups.

```mermaid
sequenceDiagram
  participant UI as Vue UI
  participant S as Schedules service
  participant SDB as schedules collection
  UI->>S: GET /schedules
  S->>SDB: find the page of schedules
  SDB-->>S: schedules, already containing class and professor names
  S-->>UI: JSON
```

What is stored is the **projection** declared for the reference. Here the schedule keeps `id`, `name`, `type`, `status`, `description`, `credits`, and `required` of its class:

```jsonc
// stored in the schedules collection: ids plus the referenced fields. GET returns it as it is.
{
  "id": "sch-1",
  "name": "Mathematics 1A - Monday",
  "class": { "id": "class-1", "name": "Mathematics 1A", "status": "active", "credits": 3, "required": "required" },
  "professors": [
    {
      "id": "prof-1",
      "name": "Ada Lovelace",
      "status": "active",
      "user": { "id": "user-1", "email": "ada@example.test" }
    }
  ]
}
```

#### How it is configured

There are three places, and each answers one question.

**1. What is embedded?** The `getReferences` of the service that stores the referenced object (the `references` of its `getConfig`). `fieldName` is the field that holds the reference (`class`, `professors[]`, `schedules[].location`), and `projection` selects the embedded fields.

```js
// src/services/schedules/schedules.service.js, getReferences
[
  { fieldName: 'class', service: ClassesRest, projection: { id: 1, name: 1, type: 1, status: 1, description: 1, credits: 1, required: 1, modifiedCount: 1 } },
  { fieldName: 'professors[]', service: ProfessorsRest, projection: { id: 1, name: 1, type: 1, status: 1, user: 1, modifiedCount: 1 } },
]
```

**2. Who is told?** The owner raises a notification after each successful `post`, `put`, `patch`, and `delete`. The config of the owner subscribes the dependent services (`initNotifications`), and the subscription projection selects what is sent. The subscriptions are kept where the owner runs (its process raises the notifications), so they are in its config. A notification lists the objects by type: `added`, `modified`, `removed` (the object does not exist anymore), or a type of the owner: the users notify `roleRemoved` when some roles of a user are removed (the user has only the schools and the roles it lost; the admins, students and professors of those schools become traces or are deleted, by the setting of the school), and `removed` only for a user that does not exist anymore.

```js
// src/services/classes/classes.config.js
initNotifications: async () => {
  const projection = { ...BaseServiceUtils.Constants.DefaultProjection, description: 1, credits: 1, required: 1 };
  for (const rest of [StudentsRest, ProfessorsRest, SchedulesRest]) {
    await ClassesRest.subscribe({
      serviceName: rest.Constants.ServiceName,
      callback: rest.notification,
      projection: { ...projection },
    });
  }
},
```

The wrapper of the owner raises the notification. The subscribers that did not get it, after all the attempts, are in the answer, and the wrapper gives them to the [resync service](#notifications-that-could-not-be-delivered):

```js
// src/services/rest/classes.rest.js
raiseNotification: async (notificationType, objs, _ctx) => {
  // a changed class can have very many students: the resync service calls the subscribers after this request
  if (notificationType !== Notification.Added) {
    const rResync = await ResyncRest.startResync(ServiceName, subscribers, objs, _ctx);
    subscribers = rResync.error ? Private.Subscribers : rResync.value; // the ones that it does not call
  }

  const r = await NotificationsUtils.raiseNotification({ serviceName, subscribers }, notificationType, objs, _ctx);
  if (r.error) {
    await ResyncRest.post(r.failed, _ctx); // [{ subscriber: 'schedules', notification }]
  }
  return r;
},
```

Only the classes, the groups (for their students), a changed school (for its users), and more than 100 schedules changed together, are [given to the resync service first](#changes-that-very-many-objects-reference); the other wrappers only notify. The groups service also gives it the groups whose schedules changed, [for their students](#the-schedules-of-a-group-in-its-students). The notification of a group does not have its students, because they can be very many.

**3. What happens on receipt?** The subscriber's `notification` handler calls the handler of that source (`onClassesNotification`, `onUsersNotification`, ...), which says what it does (they are next to `<service>.references.service.js`, one file for each source: `schedules.references.classes.service.js`): for example the schedules update a modified class where they reference it and keep a deleted one, marked `deleted` (its name stays, so the schedule still shows what it was); the students take a schedule that lists them and leave a schedule that does not list them anymore. A referenced object is updated only when it is older than the change: the same record (the same `createdTimestamp`) with a smaller or missing `modifiedCount`, or a record created again with the same id (another `createdTimestamp`, for example an account created again by an invitation); one `updateMany` for each changed record and reference (`DbOpsUtils.updateManyReferences`, and the matching add and delete helpers). The service then notifies the records whose referenced objects changed, so the objects that reference them follow: a user changes its students, a student changes its groups, a group changes its schedules, and a schedule changes its groups, then the students of these groups. A change that comes back to a service through a cycle finds its referenced objects up to date, so nothing is updated and the chain stops.

#### Who notifies whom

An arrow means: "the source raises notifications, and the target uses them to update its referenced objects". The exact lists are in the `initNotifications` of the config of each source (`src/services/<service>/<service>.config.js`).

```mermaid
flowchart LR
  schools_n["Schools"] --> users_n["Users"]
  users_n --> admins_n["Admins"]
  users_n --> students_n["Students"]
  users_n --> professors_n["Professors"]
  users_n --> usersauth_n["Users auth"]
  classes_n["Classes"] --> students_n
  classes_n --> professors_n
  classes_n --> schedules_n["Schedules"]
  groups_n["Groups"] --> students_n
  groups_n --> schedules_n
  students_n --> groups_n
  students_n --> schedules_n
  professors_n --> schedules_n
  locations_n["Locations"] --> schedules_n
  schedules_n --> professors_n
  schedules_n --> groups_n
  schedules_n --> students_n
```

Examples from this project:

- A class rename updates the class where it is referenced: in schedules, students, and professors, a moment after the answer (see [below](#changes-that-very-many-objects-reference)).
- A change of a student (for example its classes, or its status when it leaves the school) updates it where it is referenced: in groups and schedules.
- A rename of a user updates its students, professors and admins, then the groups and the schedules that keep those students.
- A change of a schedule updates it in its professors, in its groups and in the students that were added to it, then, a moment after the answer, [in the students of its groups](#the-schedules-of-a-group-in-its-students).
- A deleted class or location stays in the schedules that use it, marked `deleted`, with its name (a schedule keeps its class). A deleted group, professor or student is removed from the lists that have it.
- A school rename or status change updates the school memberships stored in every user. That is why the login response and the tenant selector need no school lookup.

#### Notifications that could not be delivered

A subscriber can be stopped, or its database can fail, for longer than the retries. The change itself is done and is not rolled back, so the notification is lost for that subscriber. The **resync service** (`src/services/resync/`) keeps it and calls the subscriber again later.

**1. The notification is saved, and the subscriber is notified later.** The service that has the change calls the resync service (`ResyncRest.post`), which saves only which object changed and which service to call for it (`targetServiceName`), never the object, because it may change again meanwhile. Each school has its own collection (`resync_<school id>`):

```js
// the class math was renamed while the schedules were stopped
{ referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math', expiresAt: ... }
```

Each target service is then done by itself, at the same time as the others, so one that is stopped does not stop them:

```text
the class math was renamed: saved for the students and for the schedules

students:   queue -> lock -> the next 5000 saved ids -> call -> stopped: they stay saved, called again later
schedules:  queue -> lock -> the next 5000 saved ids -> call -> done: they are deleted -> again, until none is left -> unlock
```

As soon as a change is saved, its target service is put in its **execution queue**: each target service has its own. The queue is only a signal, with the id of the school: when its turn comes, everything that is saved for this target service in the school at that moment is done together, so many changes that come quickly need only a few calls. A service that was stopped only for a moment has the change right after it. Every minute a timer puts the target services that still have saved notifications in their queues: they were still stopped, or the process of the resync service was. The resync service creates a job first, and the target service answers before its work, so the work can take longer than a call between services is allowed to (30 s):

```js
// POST /api/internal_v1/schedules/resync
{ job: { id: 'J1', tenantID: 'school1' }, referenceServiceName: 'classes', referenceIDs: ['math', 'history'] }
// the answer: 202, and the job J1 tells how the work goes and how it ended
```

The resync service reads the inner job of this work until its end (after 0.2 s, then less and less often, every 5 s at most), and removes the notification only after the job ended with success. A target service that fails, or whose job did not change for 5 minutes, keeps its notifications and is called again by the timer, every 3 minutes, until it succeeds; the other ones are still done. A notification is kept 7 days at most. The admins do not see these small jobs, and each try has a new one. A school that was deleted is notified again to the services that have a collection for each school, and they drop it.

The service that has the change is answered before this work. When another change for the same target service is saved during it, it is done right after it.

**2. All the references are resynced regularly.** Saving can fail too, so every 7 days the services that have references are called for each school without ids: all their references. It is one job, with an inner job for each of these services. This resync is saved too, before it is done, with an entry for each service in the same collection:

```js
{ targetServiceName: 'students', job: { id: 'J2', jobID: 'J1', tenantID: 'school1' }, isRegular: true, expiresAt: ... }
```

Then the target services are done one after the other, because each of them reads all its objects. The saved notifications are not read for it, and the ones of the other target services are still sent meanwhile:

```text
users:      queue -> lock -> call without ids -> done: its entry and its older notifications are deleted -> unlock
admins:     the same, after the users
...
schedules:  the last one
```

The Portal School has no students, no classes, ... of its own, so only two services are called for it, `users` and `users-auth`. They also do what is in no school: the deleted schools that some users still have, and the logins of the deleted users.

The entry is deleted when its service is done, so another process can go on from there. The references of a service are always the same, so every process collects them at start from the config of each service (`getReferences`, see `config.services.js`).

- When a service is done, its notifications that were saved before its start are deleted too, because all its references are updated. The ones that were saved meanwhile are sent right after it. The time of the start is saved in the entry: when the process of the resync service stops, the target service still ends its work, and the process that goes on later does not delete what was saved after this start.
- The entry of a service that failed stays saved, and only this service is called again 3 minutes later, until it succeeds: the other ones do not read all their objects each time. The admins see only the first job. A resync whose job was cancelled is not done again before its regular time.

The students, for example, go through all the groups of the school, 100 at a time, with the ids of their students, and update all the students of these groups with one database call, or with several ones when they are more than 10,000:

```text
the group:  { id: 'A', name: 'Chess', modifiedCount: 5, students: [jane, mary] }

jane has A with modifiedCount 4  -> it is updated
john has A, but he left it       -> it is deleted
mary does not have A             -> it is added
```

At the end, the groups that were deleted are deleted from the students that still have them. The `modifiedCount` of the students does not change. A group that changes after it was read is not a problem: its change is saved, and it is done right after this resync.

The classes are simpler, because a student has the list of its own classes: for each class, the students that have an older one are updated, then the deleted classes are deleted from the students that still have them. The schedules keep a deleted class, marked `deleted`, and the schedules that changed are notified, so the students, professors and groups follow. The locations of the schedules are updated in the same way, without a notification: no other service keeps them.

The professors, groups and students of the schedules are done the other way around, because a school can have 128,000 students and only a few of them directly in a schedule: the schedules service goes through its schedules, and reads only the objects that they have, each one once. 100 of them (20 groups) are updated with one database call.

```text
the schedules:  algebra has the students [jane, old1, paul], geometry has [jane]
read by ids:    jane is found                 -> updated in the schedules that have an older one
                old1 and paul are not found   -> they are looked for by their previous id
                mary had the id old1          -> algebra gets her new id, then her other fields
                paul is not found             -> he was deleted, algebra loses him
```

A person who deleted the account and is invited again gets another id, and the trace (the student or the professor) keeps the last one in `previousID`. So a schedule that missed this change still finds the person, and does not take them for deleted.

The `modifiedCount` of the schedules does not change here either: the students, professors and groups also have the schedules, and with a higher one the next resync would update them all again.

The students of the groups are done in the same way, going through the groups, and a group is written once also when many of its students changed.

The groups are the only ones that get a higher `modifiedCount` in a resync, and only when their schedules changed: the students of these groups [have to follow](#the-schedules-of-a-group-in-its-students).

The users keep their schools (the memberships), and the resync of a school updates only its own users. A deleted school has no resync anymore, so the Portal School does this part: it looks for the users that still have a school that does not exist, removes this membership, and removes the users that were invited only to that school and never logged in.

The students, professors and admins are the users that have this role in the school, so they are created and removed too, not only updated. The students service, for example, reads its students and their users, 1000 at a time, and compares them:

```text
the users of the school       the students
jane, student                 (none)         -> her student is created
john Smith, student           john Smyth     -> his student is updated
mary, only professor now      mary           -> she is kept as a trace, or deleted, by the setting of the school
(deleted)                     emily          -> the same
david, student                david          -> nothing
```

Only the fields that a student keeps are compared, not the `modifiedCount` of the user: when a school is renamed all its users get a higher one, and all the students, then their groups and schedules, would be written for nothing. A different one is changed exactly like its notification does it, with its event, and its groups and schedules are notified. So a resync with nothing different only reads (about 1 s for 20,000 students, 7 s for 128,000), and each different student takes about 7 ms.

The logins (the users-auth service) keep only the id of their user, so there is nothing to update in them, but the login of a deleted user has to be removed: while it exists, nobody can be invited again with that email. A login is in no school, so the Portal School does this part too: it goes through all the logins, 1000 at a time, and asks the users service for their users.

```text
the logins:       jane@... of the user jane, emily@... of the user emily
their users:      jane is found      -> nothing
                  emily is not found -> she was deleted: her sessions and links are ended, then her login is deleted
```

An invitation creates the user first, then its login, and the logins are read before their users, so the login of a user that is just invited is never taken for one of a deleted user. When the users can not be read nothing is deleted. With nothing to delete it takes about 0.5 s for 20,000 logins, 3.3 s for 128,000, and each deleted user takes about 4 ms.

The references of a service come from several services, and one of them can be stopped: the references from the other ones are still updated, then the job is failed and the service is called again.

Only a portal admin starts it, at any time, on the list of the schools; a school admin can not. It is saved, then it answers `202` with the id of its job before the work, or `409` when a resync of the school already waits or is in progress. The notifications of a service that are sent at that moment do not refuse it: the resync of this service waits for their end. The job is on the Jobs page of the Portal School, and cancelling it stops the resync. When it fails it is not done again: the portal admin sees it in the job and can start another one, and the regular resync of the school keeps its time.

The button in the header of the same list resyncs all the schools, also the pending and the disabled ones. They are done one after the other, so it can take long, with one job for all of them. The job has an inner job for each school, and this one has the same details as the job of only one school: an inner job for each service. A school that fails is failed in the job, and the next ones are still done. A job has at most 100 inner jobs (`JobsConstants.MaxInnerJobs`), so more than 100 schools have several jobs ("Part 2 of 3"), and the next parts wait as "Not started". Cancelling a job stops the school in progress, and the next ones of this job are not done. Only one such resync is done at a time (`409`).

All the schools are saved right after the answer, before the first one is done (300 schools: 3 s, or 19 s the first time, when their collections are created). So several processes share them, and when a process stops, the others, or the same one after its restart, go on with the same job: the school that was in progress goes on after its lock expired (5 minutes). A school that is deleted while it waits is shown in the job ("The school was deleted").

A resync never makes a school or a user active, or changes their status in any other way: it writes only the references, with the status that their objects have now. A pending school or user is made active only by a login.

```sh
# TENANT_ID: the Portal School; a school, then all the schools
curl -X POST --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/resync/$SCHOOL_ID"
curl -X POST --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/resync"
```

- **A queue for each target service** (`ResyncQueueService`): every call goes through one, and each process of the resync service has its own. A queue does 5 schools at the same time (`MaxRunningQueueEntries`), so the long work of a school does not stop the other ones, and a target service that hangs fills only its own queue. The queues are only in memory: what there is to do is saved before, so nothing is lost when the process stops.
- **The resync of several schools is done one school after the other** (`resyncAllSchools`: the regular ones, all the schools, the ones that failed), because it reads all the objects of a school. The resync of only one school, that a portal admin asked for, starts at once. A change that is received while its school waits is sent at once too, but it does not start the resync of the school before its turn.
- **One timer:** every minute, or 3 minutes after a failure (`Timer.Interval`, `Timer.RetryInterval`), it puts in their queues the target services that still have saved notifications. Then it saves the resyncs whose time has come, and does the schools that wait; the next notifications do not wait for them.
- **Several processes or pods:** a target service of a school is called by one of them at a time (`ResyncLocksService`). The process locks it (the global `resync` collection: a record for each school, and one for each of its target services) and extends the lock at each step; when it stops in the middle, the lock expires after 5 minutes and another one goes on, with what is still saved and with the same job.
- **Only known services are called.** `targetServiceName` is a name, never an address: it is looked for in the list of the services, and another name is refused (`400`) and not saved. Only another service can send one (the internal routes need the token of a service); the request of a portal admin has only the id of the school.

#### Changes that very many objects reference

A class can have all the students of a school. If its rename was notified like the other changes, the request would wait until each of them is updated: about 14 s with 128,000 students. So the wrapper gives the change to the resync service (`ResyncRest.startResync`), which saves only its id, answers, and then calls the services that reference it, with the same steps as for a lost notification:

```text
PUT /classes/math  -> the class is saved, the resync service has its id -> 200 (about 0.1 s)
                      then: the students, professors and schedules read math again and update it (14 s for 128,000 students)
```

- It is done for each changed or deleted class, for each new, changed or deleted group (only for its students, its schedules are notified), for each changed school (only for its users, the other services keep nothing of it), and for more than 100 schedules changed together (`ResyncConstants.Limits.MaxNotifiedObjs`), for example the 200 schedules of a renamed class. A new class is notified like before: nothing references it yet. A deleted school is notified too: its users lose it before the other services drop their collections. A single schedule is notified too, because few objects reference it; only the students of its groups are updated after the answer (see below).
- So the references of a class are updated a moment after the answer: one or two seconds for a class with 20 or with 1,300 students. A list that is read meanwhile still shows the old name.
- The same for a group: the students that joined it get it, the ones that left it lose it, a moment after the answer. For a group of 20,000 students the answer comes after 0.1 to 0.3 s, and the students are updated after about 2 s.
- The same for a renamed school: the answer comes after 0.1 to 0.3 s, and its users are updated after about 2 s for 20,000 users, 10 s for 128,000. With 1,000,000 users in one school it takes 140 to 230 s, in one step: this is why the resync service waits 5 minutes for a job without activity. The users service keeps only the number of the changed users, not their ids (56 MB for 1,000,000 of them), so a heap of 150 MB is enough. A school that is disabled refuses its users from that moment on, not from the answer.
- When the resync service can not be called (it is stopped), the subscribers are notified in the request, like before, so the change is not lost. For a group, the students service then reads the ids of its students from the groups service.
- Only one work at a time calls a service of a school: a change that is made while the students of the school are resynced waits for their end, and the professors and the schedules have it at once.

#### The schedules of a group, in its students

A schedule has its groups, and the students that were added to it one by one (extra: they can also be in its groups, it does not matter). It does not have the students of its groups: with them, a schedule of a group of 20,000 students would have 6.6 MB, now it has less than 3 KB. The UI reads them with the groups when the details of a schedule are opened.

A student has both, each in its place:

```js
// jane is in the group chess, and was also added to the schedule geometry
{
  id: 'jane',
  groups: [{ id: 'chess', name: 'Chess', schedules: [{ id: 'algebra', name: 'Algebra', class: { ... } }] }], // of its groups
  schedules: [{ id: 'geometry', name: 'Geometry', class: { ... } }], // where it was added
}
```

So a change of a schedule goes through its groups, and the resync service does the last step, because a group can have very many students:

```text
PUT /schedules/algebra  -> the schedule is saved, its professors, groups and added students are notified
the groups service:        chess has algebra -> updated, its modifiedCount is increased, the resync service has its id
                        -> 200 (about 0.1 s)
the students service:      jane and mary have chess -> their group gets the schedules of chess (2 s for 20,000 students)
```

- The students take only a newer group, so the groups service increases the `modifiedCount` of a group whose schedules changed, also in a resync. It does not go on forever: a resync keeps the `modifiedCount` of the students and of the schedules, so the groups have nothing new to take from them.
- When many groups change with one database call, they are found by the uuid of the change (`lastChangedUuid`, indexed), not by its time: the clocks of two machines are not the same.
- A group that is edited (its name, its students) is given to the resync service in the same way: its students get it with its schedules.
- Each student has all the schedules of its groups, so it is large when a group has many schedules: 44 KB with 100 schedules. The students are updated 10,000 at most in one database call (`StudentsConstants.ResyncStudentsChunkSize`), because a call has 30 seconds.
- When the resync service can not be called, the group has the schedule but its students do not have it yet: the regular resync of the school finds the newer group.

#### Caveats

- **Write amplification:** one change fans out to every collection that references it, and one change can touch several levels of referenced objects (user, student, group; or class, schedule, group, student). Keep the projections small. The notification projection of the owner limits what is sent.
- **Consistency:** notifications are delivered synchronously, right after the write (a direct call in one process, a REST call to the process of the subscriber otherwise), except the [changes that very many objects reference](#changes-that-very-many-objects-reference). A failing subscriber does not stop the request and is not rolled back: its handler logs the failed object and still does the next ones, and returns the failure. The delivery is then tried again with a backoff (4 attempts in all, the handlers are idempotent), except when the subscriber answers `503` (overloaded: another attempt adds load). A delivery that still fails is logged with its type, its objects and the service that did not get it, and leaves a stale referenced object until the next change. `raiseNotification` also returns it (`{ status, error, failed: [{ subscriber, notification }] }`); the wrapper gives it to the resync service (see [above](#notifications-that-could-not-be-delivered)), and the answer of the request does not change. A notification has at most 1000 objects and 4 MB (the body of a call has 5 MB at most): more objects are sent in several notifications. The memberships of a user are the exception that is checked: after an invite or a change of roles the schools are read again, so a school disabled meanwhile is applied at once. The queue-based asynchronous delivery (`broadcast` and `consume` in `base-service.notifications.utils.js`) is a placeholder and is not implemented yet.
- **Embed only what lists need:** fields that are shown in `GET` and rarely change (names, statuses, addresses). Fields that change often should be joined (mode 1) or fetched with the detail request.

### Choosing a mode

The choice is made **per reference**, not per project. A service can embed the class (small, rarely changes, shown in every row) and join the students (large, changes often).

```mermaid
flowchart TD
  q0["A list shows data that another service owns"] --> q1{"Is it read much more often than it changes?"}
  q1 -->|"no"| join["Mode 1: join on read"]
  q1 -->|"yes"| q2{"Do you need to filter or sort by it?"}
  q2 -->|"yes"| embed["Mode 2: embed it and notify"]
  q2 -->|"no"| q3{"Are the embedded fields small, like a name or a status?"}
  q3 -->|"yes"| embed
  q3 -->|"no"| join
```

## Sizing guide

How the design behaves under load, and what to do about it. Numbers are of three kinds: **measured** (a micro-benchmark on one laptop core against a stubbed database, not a load test), **derived** (counted from the code), and **assumed** (stated). Database-side figures are assumptions.

### What a request costs

| Operation                              | Cost                                                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Authenticated request, validation only | about 0.2 ms CPU (measured); 2 database reads (the session, the user), and at most one write per session every 5 minutes (its last use) |
| List request (`GET /students`)         | about 1.0 to 1.2 ms CPU (measured); 4 database reads (session, user, `find`, `count`)                                                   |
| `GET /users-auth/me`                   | about 0.5 ms CPU (measured); 2 reads                                                                                                    |
| `PUT /classes/:id` (with references)   | about 1.0 to 1.1 ms CPU (measured); 2 reads and 5 writes                                                                                |
| Login                                  | about 59 ms CPU for the two `scrypt` hashes (measured), in a thread of their own, 4 reads, 2 writes (and a delete when the user has too many sessions) |

The API processes hold no session state (the sessions are records in the database), so they scale by adding processes. The services can also be split into processes or containers of their own ([The services in several processes](#the-services-in-several-processes)), so a busy one can be scaled alone. Requests are cheap; **login is the expensive operation**, because password hashing is deliberately slow. The hashes run in the threads of node, not in the one that answers the requests, at most 3 at the same time in a process (`PasswordHashLimits` in `users-auth.constants.js`); the next ones wait for their turn. Measured with 500 logins at once in one process (a laptop, a database in memory): all are answered in 15 seconds, about 33 per second, and the other requests meanwhile in about 2 ms (at most 0.4 seconds). A login waits only when it can have its turn in 20 seconds (`MaxWait`): at most 600 turns before it, when a password takes about 100 ms (`TurnTime`) and 3 run at the same time. The next ones do not wait for nothing: they answer `503` ("The server is busy. Try again in a moment.") after 1 second, and their password is not checked. Measured with 1500 logins at once: 603 log in within about 16 seconds, the other 897 are refused after about 2 seconds. On a slower server, where a password takes longer, set a higher `TurnTime`; a login whose turn still comes after 20 seconds answers `503` too.

The new passwords (an invite, a reset, a change) have a high priority and the logins a medium one: after 3 new passwords, 1 login has its turn (`Turns`), so an invite does not wait for a wave of logins, and many invites do not stop the logins. The limit of 20 seconds is only for the logins, and it counts the new passwords and the logins that have their turn before: 600 logins can wait when there are no new passwords, 150 when there are many. A new password is never refused, because the steps before it are done already (the emailed link is used, the user of the invite is created).

### Rough capacity

Assumptions: about 1.5 ms of CPU for a cheap request (the measured cost plus driver work), 2 requests per active user per minute, one single-core process per pod at 70% utilisation, a login of about 59 ms of CPU, and a database node that serves roughly 30,000 to 50,000 simple indexed reads per second. Measure with your own data before relying on any of it.

| Load                                                         | Needs                                                                                                           |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| 1M logins in 1 hour                                          | about 18 cores of hashing, about 26 single-core pods                                                            |
| 1M logins in 10 minutes                                      | about 107 cores, about 150 pods                                                                                 |
| 1M active users at 2 requests per minute (33,000 requests/s) | about 51 cores, about 75 pods, about 120,000 database reads/s and 3,300 writes/s (the last use of the sessions) |

This table was made before the cache: the session and the user of a read request now come from the memory of the process that runs users-auth and users ([The cache](#the-cache)), so a read request asks the database less than half as often. The objects and the lists still read the database, and list counts touch the school's collection up to 1000 objects.

### The 16 MB limit of the database

MongoDB does not accept, store or answer **one object** larger than 16 MB (16,777,216 bytes). A list of many objects is not one object: the driver gets it in several batches of at most 16 MB each, without any change in the code. The limit is reached in these cases (measured, with uuid ids):

| Case | The limit | In this project |
| --- | --- | --- |
| An answer with many objects (`find`) | None for the whole answer: 20,000 whole students (67 MB) are read | The lists are read 10,000 at a time for the memory and for the time of a call, not because of this limit |
| An answer that is one object (`distinct`, a `$group` that collects ids) | 16 MB: `distinct` of the ids of 1 million students fails (`distinct too big, 16mb cap`) | Not used: the ids are read as a list, in chunks |
| One stored object | 16 MB with all its referenced objects: about 39,000 students in one group (426 bytes each) | The projection of a reference has only the fields that are shown, so the object stays small |
| One call (the filter and the update) | 16 MB with its list of ids (`$in`): 340,000 ids pass, 350,000 fail | The objects that reference a changed one are updated 5000 at a time |

An update in parts is not one operation: when a part fails, the parts before it stay written, and the same notification sent again updates the other ones (only the older referenced objects are changed). The services that reference the objects of the written parts are not notified then: a handler notifies the objects of an update that succeeded. The limit of the time of a database call (`SMALL_API_DATABASE_LIMITS`) holds for each part, not for all of them.

### What to tune first

In order of effect, none of which needs a different architecture:

1. Limits that fit a school: key the login and API limits on the account and tenant (a school is behind one network address) and keep them in a shared store.
2. Fail with `503` and `Retry-After` when the database cannot be reached, so clients back off instead of logging in again.
3. Do not hash a random password at invite (the hashes do not block the other requests, and only some run at the same time).
4. Short access tokens with a refresh token, so password logins are rare.
5. Cheaper list counts and bounded page sizes (the connections, the wait for one and the time of a database call are bounded already, `SMALL_API_DATABASE_LIMITS`).

### Queued work

Making every API call a job with a job id and polling does not help login or reads, adds about three writes and several polls per call, and makes the jobs collection the hot spot. The better fit is a **hybrid**: login, token validation, reads, and small writes stay synchronous; **notification fan-out, emails, audit events, bulk invites, school setup, and reports** go through a durable outbox, using the `broadcast` and `consume` seams that already exist. The job id then appears only for long operations, with a short wait first, then polling with backoff and jitter. The [jobs service](#jobs) follows such an operation: its progress and its state.

## Local development

Use Node.js (24), npm, Docker Compose, and MongoDB. Install the backend and the frontend separately, from their committed lockfiles (`npm ci` installs exactly the versions of `package-lock.json`):

```sh
cd src && npm ci
cd ../ui && npm ci
```

The dependency versions are pinned. After changing one, commit the updated `package-lock.json`. The CI checks every change and every week that the production dependencies have no advisory of high or critical severity (`.github/workflows/dependencies.yml`, `npm audit --omit=dev --audit-level=high`).

### Backend configuration

The backend reads its settings from the **process environment**. [src/.env.example](src/.env.example) is only a template: `src/index.js` does not load a `.env` file, so set the values in your shell, container, or process manager.

| Setting                        | What to set                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMALL_API_DEBUG`              | `1` only on a development machine: no rate limits, no HTTPS, the errors answered with their details, the example secrets and a missing legal operator accepted; the start logs it in capitals. Empty or any other value: production. `NODE_ENV` does not turn it on (the template sets `NODE_ENV=production` and leaves this empty) |
| `SMALL_API_AUTH_PROVIDER_TYPE` | `local` for username and password authentication; `firebase` is not implemented yet (it starts, and every login answers `500` Not implemented)                                                                                                                                                                                                                                                                                                                                       |
| Database                       | `SMALL_API_DATABASE_URL` and `SMALL_API_DATABASE_DB`                                                                                                                                                                                                                                                                                                                                   |
| `SMALL_API_DATABASE_LIMITS`    | optional. `connections=16;connwaitmax=30s;timeout=30s` (the defaults, each optional): the connections of each process to each member of the replica set, the wait for a free one, the time of a database call (then `503`). Keep processes x connections under what a member accepts (the clusters are 5 processes, allremote 13)                                                      |
| `SMALL_API_CACHE_LIMITS`       | optional. `size=64MB;ttl=86400s` (the defaults, each optional): the most that the cache has of the sessions, and of the users, and how long one that is not used is cached. `users=128MB` or `users-auth-sessions=128MB` gives one of the two its own limit. The cache needs a replica set ([The cache](#the-cache)) |
| Secrets                        | `SMALL_API_SALT`, `SMALL_API_AUTHPASS`, `SMALL_API_PREVAUTHPASS` (the previous one, for key rotation: a token names the key that signed it, so after the previous password is removed its tokens are refused) and `SMALL_API_S2SPASS`, generated as the template shows. In production the service does not start with the example values, weak values, or a service-to-service secret equal to an auth secret                                                                                  |
| SMTP                           | the mail server (`SMALL_API_SMTP_CONFIG`: `{ host, port, user, password, from }`). Invitations and password setup are sent by email, so it is required. Always over TLS: from the start on the port 465, by STARTTLS on another one (outside debug mode a server without STARTTLS is refused); the certificate of the server is checked |
| `SMALL_API_LEGAL_CONFIG`       | the operator named in the legal documents that every user accepts: `{ "name", "address", "email", "country" }` (legal name, address, contact email, country of the governing law). Required in production. See [Agreements](#agreements-license-terms-and-privacy)                                                                                                                     |
| Server                         | port (`SMALL_API_PORT`: the API, or the gateway when the services run in several processes), public URL (`SMALL_API_URL`: also an allowed CORS origin, the `Origin` of the calls between services, and the host of the redirects to HTTPS), and the CORS origins                                                                                                                                                               |
| `SMALL_API_PROCESSES_PORT`     | optional. The port of the first process when the services run in several (`npm run allremote`, `clusters`, `dockers`, `dockers:allremote`); the next ones follow it. `SMALL_API_PORT` + 100 by default (8180, 8181, ...)                                                                                                                                                               |
| `SMALL_API_PROCESSES_HOST`     | optional. The host of a process when the services run in several, `{name}` is the name of the process: `localhost` by default, `{name}` in the containers and in Kubernetes (named after their process; in another namespace `{name}.<namespace>.svc.cluster.local`)                                                                                                                   |
| `SMALL_API_TRUST_PROXY`        | the proxies in front of the API: their number (`1`) or addresses (`loopback, 10.0.0.0/8`). The client address (rate limits, events) is then taken from them. Not set: no proxy is trusted. **Required in production** (the service and the gateway do not start without it): the API listens on HTTP behind a TLS proxy and knows HTTPS and the client only from the proxies it trusts. With several processes it is the setting of the gateway, which sends the address and the protocol of the client, and the processes trust only the gateway (`loopback` on this machine, `loopback, uniquelocal` in the containers and in Kubernetes) |
| `SMALL_UI_URL`                 | the address of the UI. The links of the emails (set a password, open the application) point to it                                                                                                                                                                                                                                                                                      |
| `SMALL_API_COOKIE_SAMESITE`    | optional. `lax` (default) when the UI and the API are on the same site, `none` when they are on different sites. Outside debug mode the cookie is always `Secure`                                                                                                                                                                                                                      |
| `SMALL_API_RATE_LIMIT_*`       | optional limits per 15 minutes: `MAX` (all requests of an address, 1000), `LOGIN_MAX` (failed logins of an account from an address, 5), `LOGIN_ACCOUNT_MAX` (failed logins of an account, 20; a server error is not a failed login), `RESET_MAX` (reset emails of an account, 3). They are kept in each process (with several processes, each one counts the requests it serves)                                             |
| `SMALL_API_INTERNAL_ROUTES`    | `true` only when the services run in separate processes and call each other over HTTP: a process of several (`node index.js <mode> <process>`) sets it itself. Otherwise the internal routes (`/api/internal_v1`) answer `404`; block that prefix at the proxy in any case (the gateway does not send it)                                                                              |
| `SMALL_API_PORTAL_SCHOOL_ID`   | a UUID. The Portal School is created with this id at startup if it is missing                                                                                                                                                                                                                                                                                                          |
| `SMALL_API_PORTAL_ADMIN_EMAIL` | optional. The email of the first portal admin. If the Portal School has no active portal admin, it is invited at startup and receives the password setup email. See [The Portal School](#the-portal-school)                                                                                                                                                                            |
| `SMALL_API_PENDING_EXPIRES_IN` | optional. The seconds a pending user (an invitation not used) or a pending school (a signup without a login) is kept before it is removed, 259200 (72 hours) by default. See [Statuses](#statuses-change-tracking-and-deletion)                                                                                                                                                        |
| `SMALL_API_EVENTS_EXPIRES_IN`  | optional. The seconds an event (the log of actions: the global log and the log of each school) is kept before it is removed, 157680000 (5 years of 365 days) by default. See [Events](#events)                                                                                                                                                                                         |

**Emails are stored in lower case.** One mailbox is one account, so every email is normalized (trimmed, lower case) when it is validated and when it is looked up.

### Run it

On a development machine set `SMALL_API_DEBUG=1` first: without it the API runs as production, which needs a TLS proxy in front of it (`SMALL_API_TRUST_PROXY`) and strong secrets. The compose setups take it from the shell too.

```sh
cd src && npm run up                 # start the local MongoDB container
cd src && npm start                  # start the API (after setting the environment): all the services in one process
cd src && npm run clusters           # or: the services in 5 processes, behind a gateway on the port of the API
cd src && npm run allremote          # or: each service in its own process, behind a gateway on the port of the API
cd src && npm run dockers            # or: the 5 processes of clusters in containers, and the gateway
cd src && npm run dockers:allremote  # or: each service in its own container, and the gateway
cd src && npm run kubernetes         # or: the clusters in Kubernetes (the images and the settings first, see below)
cd ui && npm run serve               # start the Vue development server on this machine, always development (configure ui/.env.example first)
cd ui && npm run build               # production build of the frontend (always, whatever NODE_ENV the shell has)
```

#### The UI in production

`npm run build` makes static files (`ui/dist`), served by any web server. The page carries its content security policy (`public/index.html`, only in the production build): scripts, styles, fonts and images only from the UI (the styles of Vuetify are inline, the small fonts and images are `data:`), calls only to the UI and the API (`VUE_APP_SMALL_API_URL`), no plugins. A page can not forbid the frames itself, so the host of the UI sends these headers (the development server sends the same ones, without the policy: it runs its own scripts):

```
Content-Security-Policy: frame-ancestors 'none'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Strict-Transport-Security: max-age=31536000; includeSubDomains
```

After the login and the school selection the UI opens the page of the address (`next`) only when it is a path of the application (`ComponentsUtils.getSafeNext`: one `/`, not `//` or `/\`); anything else opens the home page.

#### The services in several processes

The same code runs the services in one process or in several. A mode is a list of processes, each with its services (`src/services/config.services.<mode>.js`):

| Mode        | Processes                                                                                                                | On this machine     | In containers               | In Kubernetes                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------- | --------------------------- | ------------------------------ |
| `alllocal`  | one: every service, they call each other directly                                                                        | `npm start`         |                             |                                |
| `clusters`  | `accounts` (schools, users-auth, users, admins, students, professors), `events` (events, jobs, resync), `classes-locations`, `groups-schedules` | `npm run clusters`  | `npm run dockers`           | `npm run kubernetes`           |
| `allremote` | one for each service, named after it                                                                                     | `npm run allremote` | `npm run dockers:allremote` | `npm run kubernetes:allremote` |

The clusters keep together what calls each other most. Every request is checked by users-auth, and a login reads the user, its schools and its roles: `accounts` makes these direct calls, and the changes of a user reach its roles in the same process. The events are written by every service, and the jobs by the long works, so these two have their own process, with the resync, which works in the background. The classes and the locations change rarely and are read by the others. The groups and the schedules notify each other.

With several processes:

- **Each process starts on its own.** `node index.js <mode> <process>` (`node index.js clusters events`) starts the services of one process: as a process on this machine, a container, or a pod of Kubernetes, in any order. It serves the internal routes, and its setup (the Portal School, then the first portal admin) is tried again for up to a minute while the services it calls do not answer yet.
- **Addresses.** Each process listens on its own port, from `SMALL_API_PROCESSES_PORT` (`SMALL_API_PORT` + 100 by default: 8180, 8181, ...), on its host (`SMALL_API_PROCESSES_HOST`: `localhost` by default, `{name}` in the containers, which are named after their process). The services call each other there, the internal routes (`/api/internal_v1`) with a service token.
- **The gateway** is a service of its own (`src/gateway/`, `node gateway <mode>`). On `SMALL_API_PORT`, it sends each request to the process of its service, so the UI keeps one address. It sends only the public routes. It finds the address of the client with the trusted proxies (`SMALL_API_TRUST_PROXY`) and sends it to the process, which trusts only the gateway.
- **Several pods of a process.** When the host of a process has several addresses (a headless Service of Kubernetes, a scaled service of compose), the requests of a session go to the same pod: the gateway chooses it by the session cookie (by the address of the client before the login), the services by the id of the user (`src/core/utils/affinity.utils.js`), so two sessions of a user can be in two pods of the first process. The pod is chosen by a hash of the session or of the user and of each address, so every caller chooses the same one without asking the others, and only the users of a pod that stops move to another one. A pod that can not be reached is replaced by the next one of the user, and is tried again after 10 seconds. The addresses are looked up again every 5 seconds: the DNS is the list of the pods, there is nothing to register.
- **On this machine** (`npm run clusters`, `npm run allremote`), `tools/local/processes.sh` starts every process of the mode and the gateway. The lines of each one start with its name (`[events] ...`). When one of them stops, or on Ctrl+C, all of them are stopped.
- **In containers** (`npm run dockers`, `npm run dockers:allremote`), each service has its container file (`src/services/<service>/<service>.Dockerfile`), and so has each cluster (`tools/dockers/clusters/<cluster>.Dockerfile`) and the gateway (`src/gateway/gateway.Dockerfile`). The compose setups in `tools/dockers/` put them together and name their images (`small-clusters/<process>`, `small-allremote/<service>`, `small/gateway`). They take the settings of the shell, as `npm start` does, and reach the MongoDB of `npm run up` through the host. Only the gateway is published. When a container stops, all of them are stopped.
- **Never root.** In a container no process runs as root: the dependencies are installed by the user `node`, and the service runs as it (uid 1000). Its code belongs to root, so the service can not change it, and the compose setups and Kubernetes also give it a file system it can not write, no capabilities of the system and no way to get them. A process stops on SIGTERM, the stop of a container or a pod (node, the first process of a container, does not do it by itself).
- **In Kubernetes** (`tools/kubernetes/`, applied with `kubectl apply -k`): a Deployment and a Service for each process, named after it, and the gateway, in the namespace `small`. The settings are a ConfigMap (`common/settings.env`) and a Secret (`common/secrets.env`, copied from `secrets.env.example` and never committed). Only the gateway is reached from outside (`kubectl -n small port-forward service/gateway 8080:8080`, or an Ingress with TLS in front of it). A network rule lets the processes take requests only from the pods of the application. The images are the ones of the compose setups (`docker compose -f tools/dockers/docker-compose.clusters.yaml build`), loaded into the cluster (`kind load docker-image`, `minikube image load`) or pushed to a registry (the `images` of the kustomization). The MongoDB is outside the setup: its address is in the Secret. The Services of the processes are headless (`clusterIP: None`), so their name gives the address of each pod; a Service created before by an earlier version must be deleted once (`kubectl -n small delete service <process>`), because this can not be changed in place. The cache pod of an earlier version is not used anymore: `kubectl -n small delete deployment,service cache`.
- **A service is in one config.** Each service has `src/services/<service>/<service>.config.js`: its start (its databases, then the service), the services notified of its changes (they are subscribed in its process, which raises the notifications), how it is called (`initComms` adds it to the direct calls and the paths of its routes to the REST calls), its setup after the start, and its routes. A new service gets its config and its container file, and is added to the three modes, the compose setups and the Kubernetes setups (`config.containers.test.js` checks that they follow the modes).

#### The cache

Every request is authorized with its session and its user, so these two are cached in the memory of the process that reads them (`src/services/cache/`): the sessions where users-auth runs, the users where users runs. A read request does not ask them from MongoDB: a `GET` of one object costs 1 database call instead of 3, in every mode. There is no cache process: the two services ask the cache with a function call, never over REST.

- **What it has.** Only the sessions and the users, each one with all its fields, by its id. Not the passwords, not the emailed links (they are used once), and not the objects of the schools.
- **Why nothing else.** The UI reads mostly lists, and only the database knows which objects match the filter of a list. The other reads by id (the details of a schedule, a group or a student) are few, and many different objects. The session and the user are asked by every request, and rarely change.
- **Which reads use it.** The authorization of a read request, and the profile. A read on the primary (the authorization of a request that changes data, a read that decides a write) never uses it. A session or a user that is refused is read again on the primary.
- **How it is used.** A service reads with `CacheService.getOne` instead of `DbOpsUtils.getOne`, with the same parameters and the same answers. The database utilities know nothing about it.
- **How it stays current.** An object is cached when it is read, and leaves the cache when it changes; the next read caches it again. Two sources give the changes, and the first one is used: the notification of the service, inside the request that changed the object, and the change stream of the database, which has every change whoever made it (an update of many objects, another pod, a change by hand). The versions are compared by `createdTimestamp` and `modifiedCount`, so a read that started before a change, or on a secondary that does not have it yet, does not bring the older object back: the object is read again on the primary, and that one is given and cached. This second read is made only just after a change. A change by hand that does not count itself in `modifiedCount` can not be compared: its object is not cached for 2 minutes.
- **An ended session.** A logout, a new password, a new email, a removed account and a login over the limit of open sessions raise a notification with the ended sessions, so the next request with one of them is refused in the same process, also when a secondary still has the session.
- **What can be older.** A change made by another pod is seen when the change stream brings it, usually after some tens of milliseconds. Until then a read request in this pod may be authorized with the older session or user (for example another session of a user who changed the password); a request that changes data is not.
- **Its limits.** 64 MB for the sessions and 64 MB for the users, by default. When one of them is full, the ones that were not used for the longest time leave first; one that was not used for 24 hours leaves too, and each use starts this time again. Both are set with `SMALL_API_CACHE_LIMITS`. Node uses only half of the memory of a container by default, so the pod of `accounts`, which has both, sets more (`NODE_OPTIONS`, in `tools/kubernetes/clusters/processes.yaml`).
- **When the change stream is disconnected.** The whole cache is emptied and closed, whatever the reason (the connection closed, the network or the server stopped answering): a disconnection is noticed after 5 seconds at most. The stream is opened again after a pause, and the cache fills again with the next reads.
- **Without it.** The change streams exist only in a replica set (one member is enough: `npm run up` starts one). Without a replica set, or while the stream is lost, nothing is cached and the services read the database; then a secondary that is late may still give an ended session to a read request.
- **Several pods of a process.** Each pod has its own cache and follows the change stream itself. The requests of a session go to the same pod, so they use the same cache.

The MongoDB of `npm run up` was a single server in the earlier versions. After an update, `npm run down` and `npm run up` create it again as a replica set of one member over the same data.

#### Upgrade of an existing database

The services create the new indexes at their start, and a new field of a reference comes with the next change or with a resync. What a version removes from the database has a script in [tools/database/](tools/database/). Run it once, while the services are stopped, before the start of the new version (after a backup):

| Script | When |
| --- | --- |
| `schedules-without-groups-students.js` | The database was used by a version whose schedules had the students of their groups. It removes these lists from the schedules, with their index, and gives a new version to the groups. After the start a portal admin resyncs all the schools (the button of the list of the schools): it puts the schedules of the groups in their students |

```sh
# the url of the database, with its name (SMALL_API_DATABASE_DB)
mongosh "mongodb://<user>:<password>@localhost:27017/<name>?authSource=admin" --file tools/database/schedules-without-groups-students.js
```

Without this script the services work, but the schedules keep the old lists with the emails of the students, and a student that reads its schedules with the API gets them.

### Tests

```sh
cd src && npm test       # unit tests (Mocha and Sinon), no database needed
cd src && npm run testdb # also the functional tests, with the MongoDB of SMALL_API_DATABASE_URL
```

The tests set their own settings (debug mode: `SMALL_API_DEBUG=1`; a test of production changes it and sets it back): the `SMALL_API_*` and `SMALL_UI_*` values exported in the shell are not used, and the unit tests never connect to a database or a mail server. `npm run testdb` uses the database `Small-Test` of `SMALL_API_DATABASE_URL` and empties it at the start; its functional tests run the flows of the API on it (login, logout, signup, invite, the reset of a password, the routes of each role, the remove of a role and the role given again, the delete of an account and its invitation again, the school settings, the expiry of the invitations).

The fixture credentials in `src/test/test-constants.js` are for tests only. They are not accounts of the application.

## Authentication

The local provider checks a username and password against the local auth collection. **The user must already exist**: users are created by an invitation (or, for the very first portal admin, by the startup setting above), never by a public signup.

```mermaid
sequenceDiagram
  participant U as Person
  participant UI as Vue UI
  participant API as API
  U->>UI: email and password
  UI->>API: POST /users-auth/login (no tenant needed)
  API-->>UI: user, schools and roles, and the HttpOnly cookie
  UI->>U: choose a school (skipped when exactly one of the user's schools is active)
  U->>UI: North School
  UI->>API: GET /students with the cookie and x-tenant-id
  API-->>UI: the students of North School
```

Login does not need a tenant. It returns the school memberships with their statuses and sets the HttpOnly `SmallApp-token` cookie. **The token itself is never returned in the JSON body.**

### UI login

The login component uses the shared API wrapper and processes the response before it opens the tenant selector:

```js
import Api from '../api/api.js';
import { processLoginResponse } from '../auth.js';

const response = await Api.login({ username, password });
const result = await processLoginResponse(response);
```

`Api.login` sends credentials. If exactly one of the user's schools is active, the UI selects it. Otherwise the user chooses. After a page refresh the chosen school stays chosen: it is checked again against the schools of the user (an active membership with roles) and cleared when it is not valid anymore. From then on the API wrapper adds the school id as `x-tenant-id`.

### Login with curl

Set the API address, then save the cookie that login returns:

```sh
API='http://localhost:8080/api/v1'
ORIGIN='http://localhost:8081'

curl --include --cookie-jar cookies.txt \
  --header "Origin: $ORIGIN" \
  --header 'Content-Type: application/json' \
  --data '{"username":"user@example.test","password":"your-password"}' \
  "$API/users-auth/login"
```

The response contains `userID`, `username`, `status`, `name`, `language`, `schools`, `agreementsPending` (the agreements to accept first, see [Agreements](#agreements-license-terms-and-privacy)), and `expires` (when the session ends). `GET /users-auth/me` answers the same fields. Pick the id of an active school from `schools` and send it on every tenant request:

```sh
TENANT_ID='school-id-from-login'

curl --cookie cookies.txt \
  --header "Origin: $ORIGIN" \
  --header "x-tenant-id: $TENANT_ID" \
  "$API/students?limit=20&skip=0"
```

To restore the session call `GET /users-auth/me` with the cookie. To log out call `POST /users-auth/logout` with the cookie: it clears the cookie and ends this session (the sessions on other devices stay open).

**Sessions.** Each login starts a session: a record in its own collection (`users-auth-sessions`) with the user, the purpose and the expiry. The cookie carries a random secret, and the record keeps only its SHA-256 hash, so a copy of the collection opens nothing. Every request checks the record, so a session ends as soon as its record is removed:

- logout ends that session;
- a password change, a password reset, an email change or a removed account ends all the sessions of the user (a password change keeps the current session with a new cookie); a login with the old password that runs at the same time is refused;
- a session without requests for 30 minutes ends (a computer left open); its last use is saved at most every 5 minutes, so most requests do not write;
- a user has at most 10 open sessions: a new login ends the oldest ones;
- the cookie and the record expire with the session (12 hours at most), and the database removes the expired records.

The limits are `SessionLimits` and `TokenExpiresIn` in `src/services/users-auth/users-auth.constants.js`.

The emailed links (reset password, invitation) have records too: a link is used once, a newer link replaces the older ones, and a password change ends them. A session token is only a session: a link can not be used as a cookie, and a cookie can not set a password.

### Agreements: license, terms and privacy

Every user accepts three agreements before using the account, one checkbox each, all required: **eula** (the end user license agreement), **terms** (the terms and conditions) and **privacy** (the privacy policy, GDPR). They belong to the users service, so they do not depend on the authentication provider; users-auth only checks them for each session.

- **Each agreement has a version and a date** (`Agreements` in `src/services/users/users.constants.js`). Its document is `src/translations/legal/v<version>/<language>.<eula|terms|privacy>.md`, in every language of the application. The service reads the current ones once at startup, fills in the operator of `SMALL_API_LEGAL_CONFIG`, the address `SMALL_UI_URL`, the version and the date, and splits them into blocks (headings, paragraphs, lists). The UI shows the blocks as text, never as HTML.
- **Reading them is public**, in the language of the request (`x-lang`): `GET /users/agreements` lists them (`{ language, data: [{ name, version, date, title }] }`) and `GET /users/agreements/:id` answers one with its document (`blocks`). The setup page, the login page and the footer of every page link to them.
- **The user itself accepts them**: `POST /users/:id/agreements` with the versions it read (`{ eula: 1, terms: 2, privacy: 1 }`). All of them are required, each in its current version; an older one (a document changed after it was read) is refused with `400`. The user keeps `agreements: { <name>: { version, date, acceptedAt } }`. No other route writes it, so nobody accepts for another user.
- **An invited user accepts them when it sets up its account**: `PUT /users-auth/setup-token/account` requires `agreements` (the same versions), checked before the link is used.
- **Accounts that have not accepted the current versions** (created before the agreements, or a document changed since) still log in. The login and `GET /users-auth/me` answer the names in `agreementsPending`, and until they accept, their session can only use the routes of the section `agreements-pending` of `config.roles.routes.json`: accept them, read the current user, log out, or delete the account. Every other request answers `403`. The UI shows the accept page instead of the page that was opened, and reads `/me` again after a `403`.
- **To publish a new version** of a document, add it in every language to the folder of the new version and change its version and date in the constants: every user accepts it again at its next request. The older folders stay: they are what the users accepted.

## API conventions

| Topic          | Rule                                                                                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Prefixes       | Public routes use `/api/v1`. Internal service routes use `/api/internal_v1` and are not for browsers or third parties                                                                                                                                                                |
| Authentication | The HttpOnly cookie, plus `x-tenant-id` on tenant routes                                                                                                                                                                                                                             |
| Lists          | `GET` on a collection returns `{ data, meta }`, where `meta` has `count`, `moreThanCount`, `limit`, `skip`, and `sort`; a list answers `200`, a page of it too. `count` stops at 1000, whatever the page asked (counting a whole large school on every list is slow): `moreThanCount: true` says there are more, and the UI shows "1-50 of 1000+". Past 1000 the UI goes on page by page (a full page shows "2001-2050 of 2050+", the last one its total); the end of a long list is reached by sorting it the other way, or narrowed by a search. `limit` is from 1, or `-1` for all (at most 10000); `skip` is from 0                                                                            |
| Queries        | The `api-query-params` syntax: `limit`, `skip`, `sort`, `projection`, and the filters a service allows, with the allowed operators only. A search is a regular expression: the UI escapes the typed text and matches the letters with or without diacritics                          |
| Languages      | A translated field (`_lang_<language>.status`, `_lang_<language>.user.status`) is searched in the language of the request (`x-lang`, the language of the UI); a filter of another language is refused                                                                                |
| Input          | The owning service validates the JSON body (none is `{}`, another content type is `415`). Unknown fields are rejected and an empty change is refused; related ids are looked up and the references are filled in. A single reference that is not found (the class of a schedule, the location of its times) refuses the write (`409`: it may have been deleted meanwhile); in a list the unknown ones are left out (a group keeps its valid students)                                                                     |
| `PATCH`        | Uses `set`, `add`, `remove`, or `unset`, depending on the service. The examples below show relation updates                                                                                                                                                                          |
| Errors         | `{ message }`, a generic text for the status. A refused request (`400`, `409` a value already used, a wrong current password or a referenced object not found, `410` a job that was cancelled, `415`) also has `detail`, the reason. `401`, `403`, `404` and `5xx` never give one; a `403` for the school has `code: "school-unavailable"` (an account is not revealed, a server error hides its cause). Debug mode adds `error`. A route that does not exist answers `404` in JSON. A body that can not be read gets the reason of the API, never the message of the parser (`Request body is not valid JSON`, `Request body is too large` with `413`) |

Example list response:

```json
{
  "data": [{ "id": "class-1", "name": "Mathematics 1A", "status": "active" }],
  "meta": { "count": 1, "moreThanCount": false, "limit": 20, "skip": 0 }
}
```

Example of a refused request (outside debug mode):

```json
{ "message": "Request is not valid", "detail": "You cannot remove yourself as admin" }
```

## Walkthrough: from a new school to a schedule

This is the usual order of things, from the point of view of the people involved. The sections below show each call in detail.

```mermaid
sequenceDiagram
  participant PA as Portal admin
  participant AD as School admin
  participant API as API
  PA->>API: POST /users-auth/signup (email, school name) in the Portal School
  API-->>AD: school created as pending, invitation email to the first admin
  AD->>API: login, then select the new school
  Note over API: the school and the admin become active
  AD->>API: POST /users-auth/invite with role professor, then student
  AD->>API: POST /classes, /locations, /groups
  AD->>API: POST /schedules (class, professors, groups, locations)
  API-->>AD: the created schedule (the lists then return it with the names of its class, professors and groups already filled in)
```

1. **A portal admin creates the school** (the Portal School is the selected tenant). The first admin is invited by email.
2. **The school admin logs in**, sets a password from the email, and selects the school. This activates the admin and the school.
3. **The admin invites people** by role. Each invitation creates (or updates) the user and adds the school membership.
4. **The admin creates the school data:** classes, locations, and groups.
5. **The admin creates schedules** that point to those records. The response and later lists contain the names of the referenced records, as explained in [Data modes](#data-modes-joins-or-notifications).

## Services and examples

All UI examples use the shared `Api` object from `ui/src/api/api.js`. Its Axios instance sends the cookie and selected tenant header automatically. Curl examples use the `API`, `ORIGIN`, `TENANT_ID`, and `cookies.txt` values from [Login with curl](#login-with-curl).

### Schools

There are two kinds of schools. They are listed separately in the API and in the UI, and the [Portal School](#the-portal-school) section explains why.

| Kind              | How it is listed                                                  | How users are added                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Managed schools   | `GET /schools` (portal admins only, the Portal School is omitted) | A school is created with `POST /users-auth/signup`, which also invites its first admin. That admin then invites the others with `POST /users-auth/invite` |
| The Portal School | Not listed. Its admins are listed with `GET /users/portal-admins` | `POST /users-auth/invite` with the role `portal-admin`, while the Portal School is the selected tenant                                                    |

**There is no school-specific "invite admin" route.** Every invitation uses the same `POST /users-auth/invite` flow, and the school comes from the selected tenant. A new user receives the signup and password setup email. An existing user receives the invite email: it gets the role at once, without an accept step (decided), and the email tells it which school added it. An invitation (and a signup) has a language (`language`: `en` or `ro`); without it, the language of the person who invites (the language of the UI, sent in `x-lang`). The email is in that language, and a new user gets it as the language of its profile.

A new school starts as `pending` and becomes `active` when its first admin logs in. A school can be disabled, and a disabled school is no longer offered in the tenant selector. Its admin disables it from the Settings page (shown with "Show disable"), after a warning and with its current password (`PATCH /schools/:id` with `{ "set": { "status": "disabled" }, "password" }`; none answers `400`, a wrong one `409`), and can not undo it: a portal admin makes it active again when the admin asks. Only a portal admin deletes a school (the Schools page, after a warning). The Portal School cannot be deleted or disabled.

```js
// managed schools
await Api.getSchools('limit=20&skip=0');
await Api.signup({ email: 'admin@example.test', school: { name: 'North School', description: 'North campus' } });
await Api.updateSchool('school-id', { name: 'North School', status: 'active' });

// the portal admins (the selected tenant is the Portal School)
await Api.invitePortalAdmin('another-portal-admin@example.test');
await Api.getPortalAdmins('limit=20&skip=0');
await Api.removePortalAdmin('user-id');
```

```sh
# managed schools
curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/schools?limit=20&skip=0"

curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"email":"admin@example.test","school":{"name":"North School","description":"North campus"}}' \
  "$API/users-auth/signup"
# -> 201 {"username":"admin@example.test","type":"user-auth","school":{"id":"...","name":"North School","status":"pending"}}

# the portal admins ($TENANT_ID is the Portal School)

curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"email":"another-portal-admin@example.test","school":{"role":"portal-admin"}}' \
  "$API/users-auth/invite"

curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/users/portal-admins?limit=20&skip=0"

curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -X PATCH \
  --data '{"remove":{"roles":["portal-admin"]}}' \
  "$API/users-auth/school/user/user-id"
```

School status can be edited so disabled schools are unavailable in tenant selection. The Portal School cannot be deleted or disabled.

**Deleting a school** (`DELETE /schools/:id`, a portal admin only) removes everything of it: the school, its collections in every service (admins, students, professors, classes, locations, groups, schedules, events, jobs, resync: each service drops its own, notified of the deleted school after the users), the users invited only to it that never logged in (with their login), and the memberships of the other users, who keep their accounts. The event of the delete is in the log of the Portal School.

The admins of a school read and change its settings (the Settings page): `removedMembers` is `keep` (the removed people stay, marked `removed` or `deleted`) or `delete` (their records are deleted, with their places in groups and schedules); `classmates` is `show` (the default: a student sees the other students of its groups and schedules) or `hide` (only itself). A `PUT` sends all the settings.

```js
await Api.getSchoolSettings('school-id');
await Api.updateSchoolSettings('school-id', { removedMembers: 'keep' });
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -X PUT \
  --data '{"removedMembers":"keep"}' \
  "$API/schools/$TENANT_ID/settings"
```

### Admins, Students, and Professors

These records are linked to users. The UI's add action uses the invite endpoint; it does not create a person record that has no user. Invite bodies require the role and selected school context. The delete of a person removes its role in the school; the record follows the school setting (kept as `removed`, or deleted). The delete of a record that is already kept (`removed` or `deleted`) removes it for good. The lists show the status of the user of the record (`user.status`), so a removed person is visible as `removed` or `deleted`.

| Record    | UI call                                                       | Collection curl                         | Invite role |
| --------- | ------------------------------------------------------------- | --------------------------------------- | ----------- |
| Admin     | `Api.getAdmins(query)` / `Api.inviteAdmin({ email })`         | `GET "$API/admins?limit=20&skip=0"`     | `admin`     |
| Student   | `Api.getStudents(query)` / `Api.inviteStudent({ email })`     | `GET "$API/students?limit=20&skip=0"`   | `student`   |
| Professor | `Api.getProfessors(query)` / `Api.inviteProfessor({ email })` | `GET "$API/professors?limit=20&skip=0"` | `professor` |

Example student invite and collection request:

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"email":"student@example.test","school":{"role":"student"}}' \
  "$API/users-auth/invite"

curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/students?limit=20&skip=0"
```

Use the same curl request with `"role":"professor"` or `"role":"admin"` for the other invite types. The table shows each collection request. The entity routers also expose `GET /:id`, `PUT /:id`, `PATCH /:id`, and `DELETE /:id` where allowed by the role matrix. There is no `POST /` for these records: a record follows the role of its user in the school, so it is made only by an invite (the role, then the record through the users notification), never for a user who is not a member.

Students and professors can be attached to classes through patch operations:

```js
await Api.updateStudentClasses('student-id', ['class-id-to-add'], ['class-id-to-remove']);
await Api.updateProfessorClasses('professor-id', ['class-id-to-add'], []);
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -X PATCH \
  --data '{"add":{"classes":[{"id":"class-id"}]},"remove":{"classes":[]}}' \
  "$API/students/student-id"
```

### Classes

Classes are school-scoped. `required` accepts `required` or `optional`; credits default to zero and status defaults to pending.

```js
await Api.getClasses('limit=20&skip=0');
await Api.createClass({
  name: 'Mathematics 1A',
  description: 'Introductory mathematics',
  credits: 3,
  required: 'required',
});
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Mathematics 1A","description":"Introductory mathematics","credits":3,"required":"required"}' \
  "$API/classes"
```

### Locations

Locations require a name and address. Schedules reference a location by ID.

```js
await Api.getLocations('limit=20&skip=0');
await Api.createLocation({ name: 'Room 12', address: 'North building, floor 2' });
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Room 12","address":"North building, floor 2"}' \
  "$API/locations"
```

### Groups

Groups contain student references. Membership changes use `add.students` and `remove.students`.

```js
await Api.getGroups('limit=20&skip=0');
await Api.createGroup({ name: 'Group A', description: 'Morning group', students: [{ id: 'student-id' }] });
await Api.updateGroupStudents('group-id', ['student-id-to-add'], []);
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Group A","description":"Morning group","students":[{"id":"student-id"}]}' \
  "$API/groups"
```

### Schedules

A schedule belongs to one class and can refer to professors, groups, and students. Its `students` are the ones that are added to it besides its groups; the students of its groups are read with the groups (`GET /groups?id=<ids>&projection=id,students`), and they have the schedule [inside their group](#the-schedules-of-a-group-in-its-students). Each schedule time includes an ISO timestamp, frequency, location ID, and optional status. Supported frequencies are `once`, `weekly`, `biWeekly`, and `monthly`.

```js
await Api.getSchedules('limit=20&skip=0');
await Api.createSchedule({
  name: 'Mathematics 1A - Monday',
  class: 'class-id',
  schedules: [
    { timestamp: '2026-11-16T09:00:00.000Z', frequency: 'weekly', location: 'location-id', status: 'active' },
  ],
  professors: [{ id: 'professor-id' }],
  groups: [{ id: 'group-id' }],
  students: [],
});
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Mathematics 1A - Monday","class":"class-id","schedules":[{"timestamp":"2026-11-16T09:00:00.000Z","frequency":"weekly","location":"location-id","status":"active"}],"professors":[{"id":"professor-id"}],"groups":[{"id":"group-id"}],"students":[]}' \
  "$API/schedules"
```

Relationship changes use `Api.updateScheduleInnerSchedules`, `Api.updateScheduleGroups`, `Api.updateScheduleProfessors`, and `Api.updateScheduleStudents`; each helper issues a `PATCH /schedules/:id` with `add` and `remove` arrays.

### Users

Users are global profile records referenced by school-backed person records. Access to other users is role-limited; a user can also access their own profile.

```js
await Api.getUser('user-id');
await Api.updateUser('user-id', { name: 'Updated Name' });
```

```sh
curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/users/user-id"
```

### Users Auth

In addition to login, logout, and `GET /users-auth/me`, the service provides `POST /users-auth/invite`, `POST /users-auth/reset-password`, `PUT /users-auth/password`, `PUT /users-auth/id`, `PATCH /users-auth/school/user/:uid`, and `DELETE /users-auth` (the current user deletes its account, with its current password `{ password }`; see [Deleting a user keeps the traces](#deleting-a-user-keeps-the-traces)). Signup is restricted to portal admins; invite is available to school admins (for their selected school) and to portal admins (for the Portal School, and for the admin of another school, named with `school.id`). Internal auth routes are not public APIs.

```js
await Api.invite({ email: 'student@example.test', school: { role: 'student' } });
await Api.updateUserPassword({ oldPassword, newPassword });
```

```sh
curl --cookie cookies.txt -H "x-tenant-id: $TENANT_ID" \
  -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' \
  --data '{"username":"user@example.test"}' \
  "$API/users-auth/reset-password"
```

The local auth provider sends a signup/password setup message to a newly created user and an invitation message to an existing user. SMTP settings and the email templates in `src/translations/` are required for delivery.

The link of a reset email opens the UI page `/reset-password`, and the link of an invitation the page `/setup-account` (`SMALL_UI_URL`). The token is in the fragment of the link (after `#`), which the browser never sends to a server; the page removes it from the address bar and sends it in a header: `x-reset-token` to `GET /users-auth/reset-token/validate` and `PUT /users-auth/reset-token/password` (a reset link only), `x-setup-token` to `GET /users-auth/setup-token/validate` and `PUT /users-auth/setup-token/account` (an invitation link only). A link is valid for 1 hour (reset) or 72 hours (invitation), and only once: it is made for the current password, so setting the password ends it. The login page has a "Forgot password?" link that asks for a reset email. The link also carries the language of the email (`lang`), and the page opens in it. The link of an invitation sets up the account: the first password and the profile of the user (`PUT /users-auth/setup-token/account` with `{ password, profile: { name, birthday?, phoneNumber?, address?, language? }, agreements: { eula, terms, privacy } }`, see [Agreements](#agreements-license-terms-and-privacy)); the link of a reset sets only the password (`{ password }`). A link used on the other page is refused (`401`) and stays valid.

Every user has a language in its profile (`language`, `PUT /users/:id`), returned by the login and by `GET /users-auth/me`: the UI opens in it. The user chooses it in its profile or with the flag in the top bar. Every email exists in each language (`src/translations/<language>.emails.json`).

### Events

Events are raised by services after mutations. School admins can query the events of their school but nobody can create them directly; event creation and notification endpoints are internal.

**Old events are removed.** An event is kept `SMALL_API_EVENTS_EXPIRES_IN` seconds after it was created (5 years by default; the privacy policy says a limited time, long enough for security and accountability, without a period, so a different setting needs no new version of it), in the global log and in the log of each school (the schools are read from the schools service). The events service removes the older ones every day, or as often as the expiry when it is shorter, in every process that runs it (an event removed by another process is not found, which is fine); the start logs the expiry and the interval in use. A MongoDB TTL index is not used: it needs a date, and `createdTimestamp` is a text (ISO). The log of a deleted school is removed at once, with the school.

```js
await Api.getEvents('limit=20&skip=0');
```

```sh
curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/events?limit=20&skip=0"
```

### Jobs

A job follows a long work: how far it is and how it ended. The jobs service does no work itself. The service that does the work (its caller) creates the job, does the work, and updates the job (`src/services/rest/jobs.rest.js`). Only services create and update jobs. School admins see the jobs of their school on the Jobs page, and can cancel them; portal admins the ones of the Portal School.

**The jobs of today** are the emails: an invitation, a setup link, the reset of a password (`jobType` `email`, `src/services/users-auth/users-auth.emails.service.js`). An email a portal admin asked for, and an email without a school (the reset), have their job in the Portal School; the others in their school. The email is sent also when the jobs service does not answer, and it is not sent when its job was cancelled before. The resync of the references of a school (`jobType` `resync`) has a job too, with an inner job for each kind of object: in the school for the regular one (created by `system`) and for its admin, in the Portal School for a portal admin.

A job that only the services need is internal (`isInternal`): it is not on the Jobs page, and it is removed after a day. A work that is done again after a failure has a new job each time.

**The user** (`user`: `{ id, username }`) is who created the job, as in an event: the logged-in user of the request, `anonymous` for a public form (the reset of a password), or `system` for what no user asked (the start, a regular task). The jobs service sets it, the caller does not give it.

**The layers.** A job has at least one inner job, and an inner job can have inner jobs too. All of them are created together:

```js
const r = await JobsRest.post(
  {
    jobType: 'import',
    titleID: 'jobs.import', // "Import of {file}"
    params: { file: 'autumn.csv' },
    innerJobs: [
      { titleID: 'jobs.import.students', parentQuota: 40 },
      {
        titleID: 'jobs.import.groups',
        parentQuota: 60,
        innerJobs: [{ titleID: 'jobs.import.names' }, { titleID: 'jobs.import.members' }],
      },
    ],
  },
  _ctx
);
const [students, groups] = r.value.innerJobs;
const [names, members] = groups.innerJobs;
```

`parentQuota` is the part of its parent that an inner job is, in percents: 100 in all the inner jobs of the same parent, or none of them has it (equal parts). Here `names` is 50 of `groups`, so 30 of the job. A single inner job is 100.

**The texts.** A job and each inner job have a title (what it is) and optionally a message (what it does now). They work like the messages of the events: `titleID` and `messageID` are ids of `src/translations/<language>.json`, `params` has the values in them, and the texts are translated in every language when they are set. A text that is not an id is shown as it is.

**The job type** (`jobType`) is the kind of work. The UI shows it with the text `job.type.<jobType>` of `ui/src/translations/<language>.json`, or as it is when there is none. A display made for one kind of job starts from it (`getJobTypeText` in `ui/src/components/components.utils.js`).

**The updates.** `JobsRest.put(id, ...)` changes any of `state`, `percentage`, `titleID`, `messageID` and `params`, one or several at once (`JobsRest.patch(id, { set: ... })` is the same change). The id is the one of an inner job or of the job. The progress is given only to the inner jobs that have no inner jobs; the others follow them:

```js
await JobsRest.put(names.id, { percentage: 60 }, _ctx); // groups: 30, the job: 18
await JobsRest.put(names.id, { messageID: 'jobs.import.done', params: { done: 600 } }, _ctx); // only the message
await JobsRest.put(names.id, { state: 'success' }, _ctx); // names: 100, groups: 50, the job: 30
```

| State                            | Meaning                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `notstarted`                     | Created                                                                                                                        |
| `started`                        | Optional: the work began, without a percentage yet                                                                             |
| `inprogress`                     | It has a progress; a parent is in progress from the first update of one of its inner jobs                                      |
| `success`, `cancelled`, `failed` | It ended. A parent ends when all its inner jobs ended: `failed` when one failed, else `cancelled` when one was cancelled, else `success` |

- **Nothing goes back.** A percentage or a state that is not further than the current one changes nothing and is not an error (`200`, with the current state and percentage). It still counts as an activity of the job (`modifiedCount`, `lastModifiedTimestamp`), so a caller sends the same progress again while a long step runs.
- **An ended job does not change.** What an update of a job or an inner job that ended answers:

  | Status | When                                                                                       | The caller                 |
  | ------ | ------------------------------------------------------------------------------------------ | -------------------------- |
  | `410`  | It was cancelled (by an admin, or without activity). No other case answers `410`           | Stops its work             |
  | `200`  | Nothing to change: the same end sent again, or a progress that arrives after the success   | Goes on                    |
  | `409`  | A conflict: another end, a new message, or a progress after a failure                      | Goes on; it is not a cancel |

- **Without activity for 10 minutes a job is cancelled**, with everything in it that did not end: its caller has stopped. The resync service waits 5 minutes for a service, and goes on with the job of a process that has stopped after 6 to 8 minutes (later only when it is busy with another school), so both come first (a cancelled resync is not done again). A job that has not started waits for its turn, so it is cancelled only after a day (`NotStartedTimeout`). It is done when the job, or the list of the jobs, is next read, not by a timer: each school has its own collection, and a timer would ask every one of them each minute.
- **A caller ends a job early** with `JobsRest.put(jobID, { state: 'failed' }, _ctx)` (or `cancelled`), with the id of the job. Everything in it that did not end gets the same end. The job is `failed` if one of its inner jobs failed before.
- **A parent is set from its inner jobs**, never incremented: after each update its percentage (their average, each with its `parentQuota`) and its state are computed from all of them as they are at that moment. So several callers at the same time give the right percentage, and when the process stops in the middle of an update, the next one repairs the parents.
- **The cost of an update** is one write for the inner job, then one read (its inner jobs, 100 at most, by an index) and one write for each of its parents: three database calls in all for one level, five for two.
- **A job is removed 30 days after its creation** (an internal one after a day), by the database.

**Cancelling a job.** A school admin cancels a job on the Jobs page (`PUT` or `PATCH /jobs/:id/state`, only `{ "state": "cancelled" }`). The job and everything in it that did not end are cancelled at once, and the event `jobs.cancel` names who did it. The work itself is done by another service, and nothing calls that service: **it finds out from its next update, which answers `410`, and it must stop there.** So every caller:

1. does its work in small steps, and updates its inner job before each step, at least once a minute (a job without activity for 10 minutes is cancelled too);
2. at a `410` stops at once: no other step, no other update. What is already done stays done;
3. after any other answer goes on with its work, also after an error: the job only shows the work, and the next update tells.

```js
for (const [index, ids] of chunks.entries()) {
  const r = await JobsRest.put(students.id, { percentage: (index * 100) / chunks.length }, _ctx);
  if (r.status === 410) {
    return; // the job was cancelled: stop
  }
  await updateStudents(ids, _ctx); // the step
}
await JobsRest.put(students.id, { state: 'success' }, _ctx);
```

**A work for another service.** A call between services has 30 seconds, so a longer work is not done inside the call. The service that asks creates the job, calls the other service with the id of an inner job, and reads the job until its end. The other service uses `JobsUtils` (`src/core/utils/base-service.jobs.utils.js`):

1. `startJob`, then it answers the call. When the job has already ended (the call arrived too late) the work is not started;
2. `updateJob` after each step of the work. It updates the job only when its last update was 2 seconds ago or more, because a work can have hundreds of short steps; so a cancelled job stops its work after at most 2 seconds and the step in progress. An error means that the job has ended: an admin cancelled it, or the service that asked does not wait anymore and ended it. The work stops there;
3. `finishJob` with the result of the work: the count of the changed objects, or the failure.

A job that only the services need has `isInternal: true`: it is not in the lists of the jobs (`GET /jobs`, the Jobs page), and it is read by its id. An inner job is read by its id too (`JobsRest.getOne`), without the other ones of its job: the service that waits for the end of a work reads only its inner job.

**The Jobs page** (school admins; portal admins in the Portal School) lists the jobs, the newest first: the type, the title with the message under it, the state, the progress and the time it was created. The list can be sorted by all of them except the title, and searched by all of them except the progress. The more info of a job (its expanded row) shows who created it, its last update and its inner jobs; an inner job that has its own inner jobs (a school, in the resync of all the schools) shows them when it is expanded. The jobs in progress are read again every 5 s, until they end, with the inner jobs of an expanded one; the other rows do not change, and nothing is read while the page is in a hidden tab. The rest of the list does not refresh by itself: a new job is shown by the refresh button next to its title. A job can still end just before it is cancelled: its cancel is then refused (`409`), the page says that the job has already ended, and reads the list again.

```js
await Api.getJobs('limit=20&skip=0'); // the jobs, without their inner jobs
await Api.getJob(id); // one job with its inner jobs
await Api.updateJobState(id, { state: 'cancelled' });
```

```sh
curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/jobs?limit=20&skip=0"
# only the progress: the inner jobs are not read
curl --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" "$API/jobs/$JOB_ID?projection=state,percentage"
# cancel it
curl -X PUT --cookie cookies.txt -H "Origin: $ORIGIN" -H "x-tenant-id: $TENANT_ID" -H "Content-Type: application/json" -d '{"state":"cancelled"}' "$API/jobs/$JOB_ID/state"
```

## Code map

| Area                                                          | Location                                                                                                                                                                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service startup and configuration                             | `src/index.js`, `src/services/config.services.js`, the modes `src/services/config.services.<mode>.js`, the config of each service `src/services/<service>/<service>.config.js`                                                                          |
| The processes and the gateway (several processes)             | `src/gateway/` (`node gateway <mode>`), `tools/local/processes.sh` (on this machine), `tools/dockers/` and the `*.Dockerfile` of each service, cluster (`tools/dockers/clusters/`) and the gateway (in containers), `tools/kubernetes/` (in Kubernetes) |
| The cache | `src/services/cache/` (the sessions and the users, in the process that reads them), `src/core/utils/cache.utils.js` (the limits), `src/core/utils/db-change-stream.utils.js` (the changes of the database) |
| The notifications that could not be delivered, the resync of the references | `src/services/resync/`, the `resync` of each `<service>.references.service.js` and its `<service>.references.<source>.service.js` files |
| The hashes of the passwords | `src/services/users-auth/users-local-auth.service.js`, `src/core/utils/queue.utils.js` (only some at the same time, the next ones wait) |
| Settings of the application (from the environment)            | `src/services/config.settings.js`                                                                                                                                                                                                                       |
| Role-to-route policy                                          | `src/services/config.roles.routes.json`                                                                                                                                                                                                                 |
| What each role sees                                           | `src/services/roles.permissions.js`                                                                                                                                                                                                                     |
| Domain service modules                                        | `src/services/<service>/`                                                                                                                                                                                                                               |
| Service-to-service REST wrappers                              | `src/services/rest/`                                                                                                                                                                                                                                    |
| Shared MongoDB, validation, references, events, notifications | `src/core/utils/` (a library: no reference to this application, it receives its settings)                                                                                                                                                               |
| Authentication and invitation flows                           | `src/services/users-auth/`                                                                                                                                                                                                                              |
| Legal documents (license, terms, privacy), their acceptance   | `src/translations/legal/`, `src/services/users/users.agreements.service.js`                                                                                                                                                                             |
| Web server, middleware, and security headers                  | `src/web-server/`, `src/core/web-server/`                                                                                                                                                                                                               |
| Backend tests                                                 | `src/test/test/` and `src/core/test/`                                                                                                                                                                                                                   |
| Vue API client and role-derived permissions                   | `ui/src/api/`, `ui/src/auth.js`                                                                                                                                                                                                                         |
| Vue pages and shared tables                                   | `ui/src/components/`                                                                                                                                                                                                                                    |
| Vue routing and tenant selection                              | `ui/src/router/`, `ui/src/components/base.tenant.select.vue`                                                                                                                                                                                            |
