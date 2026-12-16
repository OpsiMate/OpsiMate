# Configuration Examples

This folder contains example configuration files for different deployment scenarios.

## Available Configurations

### `config.yml`

- **Purpose**: Local development configuration
- **Database**: Uses local file system path
- **SSH Keys**: Uses local file system path
- **Usage**: Copy to project root as `config.yml` for local development

### `container-config.yml`

- **Purpose**: Docker container configuration with volume mounts
- **Database**: Container path with volume mount
- **SSH Keys**: Container path with volume mount
- **Usage**: Mount as volume in Docker container

### `docker-config.yml`

- **Purpose**: Alternative Docker configuration
- **Usage**: Alternative container configuration example

### `custom-docker-config.yml`

- **Purpose**: Example of custom Docker configuration
- **Features**: Shows how to customize database names and paths
- **Usage**: Template for creating environment-specific configs

## How to Use

### For Local Development

```bash
# Copy the local development config
cp configuration_example/config.yml ./config.yml

# Edit paths to match your local setup
# Then run: npm run dev
```

### For Docker

```bash
# Use the container config as a volume mount
docker run -d \
  --name OpsiMate-app \
  -p 3001:3001 -p 8080:8080 \
  -v $(pwd)/data/database:/app/data/database \
  -v $(pwd)/data/private-keys:/app/data/private-keys \
  -v $(pwd)/configuration_example/container-config.yml:/app/config/config.yml \
  OpsiMate
```

### For Custom Environments

```bash
# Create your own config based on examples
cp configuration_example/container-config.yml my-production-config.yml

# Edit as needed, then mount it
docker run -d \
  --name OpsiMate-prod \
  -p 3001:3001 -p 8080:8080 \
  -v $(pwd)/data/database:/app/data/database \
  -v $(pwd)/data/private-keys:/app/data/private-keys \
  -v $(pwd)/my-production-config.yml:/app/config/config.yml \
  OpsiMate
```

## AI assistants (MCP)

OpsiMate ships a [Model Context Protocol](https://modelcontextprotocol.io) server as its own container, `opsimate/mcp` (the `mcp` service in `docker-compose.yml`; `mcp.enabled` in the Helm chart). An assistant such as Claude Code, Claude Desktop or Cursor connects to it and can answer questions about your dashboards and alerts. Everything it offers is read-only.

It holds no credentials of its own: each MCP client authenticates with the API token (`x-api-token`, the `security.api_token` of the configuration) or a user's login token, and the container forwards that to OpsiMate's REST API as received. A Viewer stays a Viewer, and OpsiMate's logs see the real caller. Tokens in the query string are refused.

| Variable                    | Default               | Meaning                                                                           |
| --------------------------- | --------------------- | --------------------------------------------------------------------------------- |
| `OPSIMATE_URL`              | `http://backend:3001` | Where OpsiMate's API is, as seen from the container                               |
| `MCP_PORT` / `MCP_HOST`     | `3100` / `0.0.0.0`    | Where the Streamable HTTP endpoint listens                                        |
| `MCP_PATH`                  | `/mcp`                | The endpoint's path                                                               |
| `MCP_RATE_LIMIT_PER_MINUTE` | `240`                 | Requests per caller per minute; `0` = no limit. Over it: `429` with `Retry-After` |
| `OPSIMATE_TIMEOUT_MS`       | `15000`               | How long one call to OpsiMate may take                                            |

- **Connect Claude Code:** `claude mcp add --transport http opsimate http://<host>:3100/mcp --header "x-api-token: <token>"`. **Settings → AI → AI assistants (MCP)** in the app has ready-to-paste snippets for Cursor, VS Code and Claude Desktop.
- **Clients that start a local process** (Claude Desktop) run the same image over stdio, with the credential in the environment rather than on the command line: `docker run -i --rm -e OPSIMATE_API_TOKEN --add-host=host.docker.internal:host-gateway opsimate/mcp node apps/mcp/dist/cli.js --stdio --url http://host.docker.internal:3001` (the `--add-host` is what makes `host.docker.internal` resolve on Linux Docker Engine; Docker Desktop does it by itself).
- `GET /health` on the container reports that it is up and its version (not the OpsiMate URL: the endpoint is unauthenticated).
- The rate limit is a fair-use limit per credential for assistants that loop, not an abuse control: a caller with a different token gets its own bucket. Keep the endpoint inside your network or behind the same gateway as OpsiMate.

## Alert Owner from the Webhook

A source can also say how an alert gets fixed, on a `fix` tag (every integration reads it; the generic webhook also takes a top-level `fix`): `manual`, or `auto` for an alert the source repairs and resolves on its own. An **auto-fixed alert is not resolved by people** — the Resolve button is disabled for everyone, admins included, and a selection holding even one such alert cannot be bulk-resolved; the API answers 409. The source's own recovery (its webhook, or the API token on `DELETE /api/v1/alerts/:id`) resolves it as before.

A source can say who owns an alert: the generic webhook (`POST /api/v1/alerts/custom`) takes a top-level `owner`, and every integration (Grafana, Datadog, Zabbix, GCP, Uptime Kuma) reads an `owner` label/tag. The value is a user's **username** (`idanl`) or email; anything with an `@` is an email. A bare name that matches nobody is also tried as the address the (deprecated) `login.default_email_domain` completes it to.

- Local users are matched by username or email, ignoring letter case. With LDAP on, a directory user who has never logged in is looked up with the service account — by username or email, the same way a login is — and, when in a mapped group, provisioned on the spot exactly as their first login would.
- The owner is a default, not an authority: a name fills an **empty** owner only. A re-send with another name never replaces an owner a person set by hand, and leaving it out — field and `owner` label alike — leaves the owner alone.
- Sending `owner` **empty** (`""` or `null`, or an empty `owner` label) **removes** the owner — also one a person set by hand — and takes the alert out of its incident. The response says `unassigned`; when there was an owner to remove, the history reads "Owner removed" and the `owner_unassigned` callback fires (on an alert nobody owns it is a no-op). Like everything about the owner, a removal that fails never fails the webhook: the response says `kept`, meaning the removal was not confirmed — check the alert, or send the empty `owner` again. Within one backend instance, webhooks for the same alert apply their `owner` in arrival order even when a directory lookup is slow, so an assignment followed by a removal ends unowned — a later name still never replaces an existing owner. A sender that updates the same alert in quick succession should wait for each response before sending the next; across several backend replicas that is the only ordering guarantee.
- Nobody matching, or the directory being down, never fails the webhook: the alert is stored unassigned and the response's `owner` field says `not_found` (otherwise `assigned`, `kept` or `unassigned`). No `owner_assigned` callback fires for a webhook owner — that is for a person's decision.

## Usernames, and Accounts without an Email

Every account has a **username**: 2-64 characters, lowercase letters, digits, dot, underscore or hyphen (`idanl`, `j.smith`, `svc-deploy`), unique ignoring case. The email is optional. A user signs in with either one in the login field; anything with an `@` is taken as an email.

- Creating a user through `POST /api/v1/users` takes `username` and an optional `email`. A caller that sends only an `email` gets the address's local part as the username, normalized: lowercased, any character outside the allowed set folded to `-`, and a `user-` prefix when fewer than 2 characters remain (`dana@company.com` → `dana`, `Dana+ops@company.com` → `dana-ops`, `a@company.com` → `user-a`); when that name is taken the next free numbered variant (`dana2`) is used, and the response carries the username that was assigned. A `username` asked for explicitly is never changed: it is refused when taken.
- Existing installations are migrated on startup: every account gets the local part of its email as its username, normalized the same way (oldest account first; a name already taken gets a numeric suffix, which the server log reports), and the email column stops being required. Everyone keeps signing in with their email as before.
- A user **without** an email cannot receive a password-reset link or the welcome mail; an admin sets their password from the Users page instead. Directory (LDAP) accounts never needed either.
- **A sole admin without an email who forgets the password** has no in-app path (the admin reset refuses the caller's own account). Keep two admins, or give admins an address. Failing both, set a new hash directly in the database — on the server, with the service stopped:

  ```bash
  HASH=$(node -e "require('bcrypt').hash(process.argv[1], 10).then(console.log)" 'new-password') &&
    [ -n "$HASH" ] &&
    sqlite3 /path/to/opsimate.db "UPDATE users SET password_hash = '$HASH' WHERE username = 'idanl';"
  ```

  Run the `node` line from the server's directory (it needs the server's `bcrypt` dependency); the next login with the new password works at once. Nothing else about the account changes.
- `PATCH /api/v1/users/role` takes `username` (or `email`); `PATCH /api/v1/users/:id` can rename the username and set or clear (`null`) the email. Directory accounts keep the identity the directory gave them.

### Login Session Length

A login lasts **7 hours** by default — one shift. Operators share workstations, and with the week-long session OpsiMate used to issue, the next shift kept working under the previous operator's account, so its actions were attributed to the wrong person. Five minutes before the session ends the app shows a warning toast so nothing half-typed is lost; when it ends, the login page says "Your session expired. Please log in again." and returns the person to the page they were on.

An admin changes it in **Settings → Users → Login session** (a pick list: 1 hour … 7 days); the change applies to the next login, no restart, and is recorded in the audit log. A deployment that manages it centrally pins it instead, in the file or the environment:

```yaml
auth:
  session_ttl: 7h # or AUTH_SESSION_TTL=7h; <number><s|m|h|d>, or a bare number of seconds
```

A pinned value wins over the page, which then shows it read-only (the environment variable wins over the file). An unusable value (`0`, `soon`, `1.5h`) is logged once and ignored. The file is read when the server starts, so restart after changing it; logins from then on get the new length, and sessions already issued keep the length they were given.

### Login with a Short Name (deprecated)

Before usernames, a bare name could be completed with the installation's domain:

```yaml
login:
  default_email_domain: company.com # or LOGIN_DEFAULT_EMAIL_DOMAIN=company.com
```

`idan` then also tries `idan@company.com` — for local accounts and directory (LDAP) accounts alike, since the directory lookup receives the completed address. Completion applies to a login sent in the legacy `email` field and to webhook `owner` values (after the exact username); a bare name sent as `identifier`, which is what the login form sends, is a username and only that. Kept so webhooks and logins that relied on it keep working; new installations do not need it.

## LDAP / Active Directory Login

OpsiMate can sign users in against an LDAP directory (OpenLDAP, Active Directory, FreeIPA, ...).
Nobody needs to be invited: a directory user's OpsiMate account is created the first time they log in, and their role is re-read from their groups at every login. People sign in with their directory **username** (`uid`; `sAMAccountName` on Active Directory) or their email.

How it works:

1. OpsiMate binds with a read-only service account and searches `search_base` for what the user typed: a username is matched against `username_attribute` (default `uid`), an email against `email_attribute` (default `mail`). The default `search_filter` is `(|(uid={{login}})(mail={{login}}))`; a custom one must contain `{{login}}` (`{{email}}` is accepted as its old name). The previous default, `(mail={{email}})`, is read as "no custom filter" when it comes from the settings page (which saved it before usernames) or from `config.yml`, so username logins work after an upgrade; `LDAP_SEARCH_FILTER` is taken as written. To keep sign-in email-only on purpose, use `(mail={{login}})` — with your `email_attribute` in place of `mail` if it is not the default (`(userPrincipalName={{login}})`). The matching entry must itself list the typed value in that attribute — an entry that merely matched the filter is refused.
2. It checks the password by binding as that entry. OpsiMate never stores directory passwords.
3. It reads the user's groups (`memberOf`, or a group search) and maps them to a role through `role_mapping`. The highest role wins. Users in no mapped group are refused unless `default_role` is set.
4. The OpsiMate account gets the directory username as its username and the entry's `mail` as its email (none, if the entry has no address). Name, role, username and email follow the directory at every login, with two exceptions that keep the stored value: an entry that lists no address (that is also what an unreadable or misnamed attribute looks like), and a new address or username that another OpsiMate account already holds.

Security notes:

- **Prefer full group DNs in `role_mapping`, at least for `admin`.** A bare name like `admins` matches _any_ group whose name is `admins`, anywhere the lookup can see. Anyone who can create or own a group there could grant themselves that role.
- An OpsiMate account belongs to the directory entry (DN) that created it. If another entry later answers for the same username or email (for example a reused name or address, or an entry that was moved or renamed), that login is refused and the server log says so. Delete the OpsiMate user to let the new entry sign in.
- After 5 failed directory logins for one directory account within 15 minutes — whichever of its names (username, email) was typed — OpsiMate answers 429 without asking the directory. Before the entry is found, the same count applies to the login name as typed. This protects the account from being locked by the directory's own lockout policy. Keep your directory lockout threshold above this number. The trade-off is that anyone who knows a user's username or email can block that user's OpsiMate login for 15 minutes. Without the limit, the same guesses would lock their directory account everywhere. If your directory has no lockout policy, you can raise the limit or turn it off with `login_max_failures` / `LDAP_LOGIN_MAX_FAILURES` (`0` = no limit). Through the legacy `email` login field (and for webhook `owner` values) with the deprecated `login.default_email_domain` set, a bare name is also searched as the completed address — one more search, still a single bind; the login form's `identifier` field never completes a name.
- Role and name changes in the directory apply at the user's next login. A session that is already open keeps its role until the token expires.

Local accounts, such as the first admin, always sign in locally. That is your way in if the directory is down or misconfigured. A directory entry can never take over a local account with the same username or email.

The easiest way to set it up is in the app: **Settings → Users → Directory login (LDAP)**, as an admin. Fill in the connection, service account, search base and group-to-role mapping, press **Test connection** (it runs on what is in the form, before anything is saved; add a username or email to see the role they would get — the page's test field takes a username from the UI update on; the API's `login` field takes one already), then switch it on and **Save**. Changes apply immediately, without a restart. The service-account password is stored encrypted and never shown again, and every change is recorded in the audit log.

**Test connection** runs on whatever is in the form, saved or not, and says which step failed (connect, service account, search base, user lookup). When the server refuses a save, the page marks the field it objected to.

Choose the connection security that fits: **LDAPS** (recommended), **StartTLS**, or **None**. Unencrypted `ldap://` is allowed - it is fine for a local test directory or an isolated network - but passwords then cross the network in clear, so use LDAPS or StartTLS in production.

### Trying it out with a test directory

No directory at hand? `docker-compose.ldap.yml` in the repository root starts a throwaway OpenLDAP (the [Planet Express test directory](https://github.com/rroemhild/docker-test-openldap)) with users, groups and `memberOf` already in place:

```bash
docker compose -f docker-compose.ldap.yml up -d
```

Then, in **Settings → Users → Directory login (LDAP)**:

| Setting            | Value                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Server URL         | `ldap://localhost:10389` (security: **None**), or `ldaps://localhost:10636` with "Verify the server certificate" off (self-signed) |
| Bind DN / Password | `cn=admin,dc=planetexpress,dc=com` / `GoodNewsEveryone`                                                                            |
| Search base        | `ou=people,dc=planetexpress,dc=com`                                                                                                |
| Search filter      | `(\|(uid={{login}})(mail={{login}}))` (default)                                                                                    |
| Admin groups       | `cn=admin_staff,ou=people,dc=planetexpress,dc=com`                                                                                 |
| Viewer groups      | `cn=ship_crew,ou=people,dc=planetexpress,dc=com`                                                                                   |

Press **Test connection** with `professor` (or `professor@planetexpress.com`) to see the admin role, or `fry` for viewer; `zoidberg` is in neither group and shows what a refused user looks like. Switch LDAP on, Save, sign out, and log in as `fry` with password `fry` — `fry@planetexpress.com` works too. (Signing in with a bare username from the browser form, and the test field taking one, arrive with the UI update; until then use the address in the browser, or the API's `identifier` field.) The directory listens on `localhost` only (its admin password is public). If OpsiMate itself runs in Docker, attach its container to the `opsimate-ldap-test` network and use the container name instead of `localhost` — this works the same with Docker Desktop and Docker Engine on Linux:

```bash
docker network connect opsimate-ldap-test <opsimate-server-container>
# Server URL: ldap://test-ldap:10389  (or ldaps://test-ldap:10636)
```

(For Compose-managed OpsiMate, add `opsimate-ldap-test` as an external network on the server service instead.) `docker compose -f docker-compose.ldap.yml down -v` throws the directory away, volumes included.

For deployments configured as code, you can set the same options on the server instead. If config.yml has an `ldap:` section or any `LDAP_*` variable is set, the server configuration takes priority, and the Settings page shows it read-only.

Configure it in the `ldap:` section of your config file (see the commented example in `default-config.yml`) or with environment variables:

| Variable                                                                                                     | Example                                                          |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `LDAP_ENABLED`                                                                                               | `true`                                                           |
| `LDAP_URL`                                                                                                   | `ldaps://ldap.example.com:636`                                   |
| `LDAP_START_TLS`                                                                                             | `true` (with an `ldap://` URL)                                   |
| `LDAP_BIND_DN` / `LDAP_BIND_PASSWORD`                                                                        | service account                                                  |
| `LDAP_SEARCH_BASE`                                                                                           | `ou=people,dc=example,dc=com`                                    |
| `LDAP_SEARCH_FILTER`                                                                                         | `(\|(uid={{login}})(mail={{login}}))` (default)                   |
| `LDAP_USERNAME_ATTRIBUTE`                                                                                    | `uid` (default); `sAMAccountName` for Active Directory           |
| `LDAP_NAME_ATTRIBUTE` / `LDAP_EMAIL_ATTRIBUTE`                                                               | `displayName` / `mail`                                           |
| `LDAP_GROUPS_ATTRIBUTE`                                                                                      | `memberOf`                                                       |
| `LDAP_GROUP_SEARCH_BASE` / `LDAP_GROUP_SEARCH_FILTER`                                                        | `ou=groups,dc=example,dc=com` / `(member={{dn}})`                |
| `LDAP_ROLE_ADMIN_GROUPS`, `LDAP_ROLE_EDITOR_GROUPS`, `LDAP_ROLE_OPERATION_GROUPS`, `LDAP_ROLE_VIEWER_GROUPS` | `cn=ops,ou=groups,dc=example,dc=com;sre` (`;` or `\|` separated) |
| `LDAP_DEFAULT_ROLE`                                                                                          | `viewer`                                                         |
| `LDAP_TLS_CA_FILE`                                                                                           | `/app/data/ldap-ca.pem`                                          |
| `LDAP_TLS_REJECT_UNAUTHORIZED`                                                                               | `true` (only set `false` for testing)                            |
| `LDAP_TIMEOUT_MS`                                                                                            | `5000`                                                           |
| `LDAP_LOGIN_MAX_FAILURES`                                                                                    | `5` (default; `0` = no limit)                                    |

Use `ldaps://` or StartTLS: with plain `ldap://` passwords cross the network unencrypted, and OpsiMate logs a warning at startup. If the configuration is incomplete, LDAP stays off and the reason is logged.

For directory accounts, passwords, usernames and emails are managed in the directory. OpsiMate hides the password change, admin reset and "forgot password" for them.
