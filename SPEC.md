# Query Doctor SQL comment tags

Status: draft.

This document defines the comment every integration in this repository appends to the SQL it
sends, and how a reader such as Query Doctor parses it back. It extends the sqlcommenter format
published by Google ([google/sqlcommenter](https://github.com/google/sqlcommenter), Apache 2.0)
with keys that name the code that sent each statement. Both upstream repositories, Google's and
OpenTelemetry's copy, are archived, so the format is restated here in full rather than linked.

The key words MUST, SHOULD and MAY are used as in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

```sql
SELECT id FROM orders WHERE customer_id = $1/*db_driver='drizzle',file='%2Fsrv%2Fapp%2Fsrc%2Forders.ts%3A42%3A9',func_name='OrderService.list'*/
```

## 1. The comment

### 1.1 Serializing a pair

For each key and each value:

1. Encode the text as UTF-8 and percent-encode every byte except `A-Z a-z 0-9 - _ . ! ~ * ' ( )`.
   This is JavaScript's `encodeURIComponent`. Encoding more characters is allowed, since readers
   decode any percent-encoding.
2. Replace each `'` with `\'`.

A pair is written `key='value'`. Percent-encoding `,`, `=` and `/` is what keeps a value from
splitting a pair, ending a pair early, or closing the comment with `*/`.

### 1.2 Building the comment

Pairs MUST be joined with `,` and SHOULD be sorted by serialized key, in byte order. Sorting makes
the same tags produce the same text, so one call site sends one statement text.

The comment is `/*` + pairs + `*/`, with no spaces inside. A writer with no pairs to send MUST
NOT append an empty comment.

### 1.3 Placing it

- The comment MUST be appended to the end of the statement.
- When the statement ends with `;` (ignoring trailing whitespace), the comment MUST go before
  that `;`. With the comment after it, Postgres records the statement without the comment, so the
  tags are lost. This was measured on Postgres 17 through node-postgres.
- When the statement already ends with a `/* */` comment, before any trailing `;`, the writer MUST
  send it unchanged. Readers take only the last comment, so a second one would hide the first.
- A comment elsewhere in the statement, such as a leading `/* hint */` or an EF Core `TagWith`
  line, does not stop the writer. This differs from Google's spec, which leaves any statement
  holding a comment unchanged.

## 2. Keys

### 2.1 `file`

The place in the application that sent the statement: `path:line` or `path:line:column`.

- The path SHOULD be relative to the repository root, with `/` separators. When the writer
  cannot find that root, it MUST send the absolute path. It MUST NOT shorten a path any other way,
  such as by cutting it at `src/`: a shortened path cannot be opened and can name two files.
- The column MUST be left out when the runtime does not provide one. A writer MUST NOT send a
  placeholder column such as `:1`.
- The frame is the first one that belongs to the application: frames from the ORM, the driver,
  the integration and the language runtime are skipped.
- A write the ORM queues and sends later, at a flush or a commit, SHOULD name the application
  call that queued it, such as `persist` or `remove`, when the integration can see that call.
  Otherwise it names the application frame that caused the flush, such as `commit`, `flush` or
  `SaveChanges`.

`file` SHOULD be sent whenever a call site is known, even when no other key is. Query Doctor
uses it to link a statement to its code and to leave out statements sent from tests.

### 2.2 `func_name`

The function or method containing the call site, in the form the language uses to print it:

| Language | Form | Example |
| --- | --- | --- |
| Java, C#, PHP | `Type.method` | `OrderService.list` |
| Python | qualified name | `OrderService.list_orders`, `list_orders` |
| JavaScript, TypeScript | `Type.method` or function name | `OrderService.list`, `listItems` |
| Go | last import path element, then the function as Go prints it | `handlers.(*Server).ShowUser` |
| Rust | the function path, without the call site's own module | `UserRepo::find` |

A closure or lambda is named after the function that holds it. When there is no name, the key
MUST be left out; a writer MUST NOT send a placeholder such as `anonymous`.

### 2.3 Request keys

- `route`: the route pattern, such as `/api/users/:id`, never the request path. `/api/users/42`
  would make a route per user.
- `method`: the HTTP method of the request.

These come from request-scoped storage that the application's middleware fills in.

### 2.4 `db_driver`

The name of the ORM or driver the integration wraps, such as `drizzle`, `sqlalchemy` or
`database/sql`.

### 2.5 Other keys

Writers MAY send other keys, such as `traceparent` and `tracestate` from the
[OpenTelemetry SQL commenter convention](https://opentelemetry.io/docs/specs/semconv/db/database-spans/#sql-commenter),
or `controller`, `action` and `framework` from Google's integrations. Readers MUST keep keys they
do not recognize.

### 2.6 OpenTelemetry names (informative)

The keys predate OpenTelemetry's stable code attributes, and stay as they are because every
integration and reader already uses them. They map as follows:

| Key | OpenTelemetry attribute |
| --- | --- |
| `file` path | `code.file.path` |
| `file` line | `code.line.number` |
| `file` column | `code.column.number` |
| `func_name` | `code.function.name` |
| `route` | `http.route` |
| `method` | `http.request.method` |

## 3. Reading

A reader:

1. Takes the last `/*` and the last `*/` in the statement, and parses them only if nothing but
   whitespace or one `;` follows the `*/`. Postgres 18's `pg_stat_statements` writes `/*, ... */`
   inside a normalized `IN` list, which this rule passes over.
2. Splits the text between them on `,`, then each pair into key and value at `=`. A pair without
   both a key and a value is skipped.
3. Removes one `'` at each end of the value, replaces `\'` with `'` in the key and value, then
   percent-decodes both. A pair that fails to decode is skipped; the others are kept.
4. Accepts `symbol` for `func_name`, and `http_method` for `method`.
5. Accepts a `file` value holding several call sites separated by `;`, and uses the first. No
   integration in this repository writes one yet.

`pg_stat_statements` keeps the first text it records for each statement. Two call sites that send
the same SQL share that entry, so only the first call site's tags are recorded.

## 4. Conformance

Integrations in this repository, checked against sections 1 and 2 on the draft date.

| Integration | `file` path | Column | `func_name` | Conforms |
| --- | --- | --- | --- | --- |
| Python: SQLAlchemy, Peewee | absolute | Python 3.11+ | yes | yes |
| Python: Django, Flask, FastAPI, psycopg2, psycopg 3 | absolute | Python 3.11+ | yes | yes; `route` and `method` from Django's middleware, and from the Flask or FastAPI request on the psycopg2 and psycopg cursors |
| Java: Hibernate, MyBatis | absolute from a build directory; from a jar, relative to the repository root when the jar was built with `sqlcommenter-source-index`, else not sent | none | yes | yes, unless that index was built without `.git` for a module below the repository root |
| Java: Spring MVC interceptor | none: sends no SQL, only request keys | | | yes; `route` and `method` on Hibernate and MyBatis statements sent during a controller method |
| .NET: Dapper | absolute | yes | yes | yes; `route` and `method` from ASP.NET Core once the app registers `IHttpContextAccessor` |
| .NET: EF Core | absolute | yes | yes | yes; `route` and `method` from ASP.NET Core once the app registers `IHttpContextAccessor` |
| PHP: Eloquent, Doctrine | absolute | none | yes | yes; `route` and `method` from Laravel's matched route, and from Symfony's main request when the Doctrine middleware is autowired |
| Ruby: Rails (Active Record) | absolute | none | yes | yes |
| Go: database/sql, GORM, pgx; `route` and `method` from net/http, chi, gin, Echo v4, gorilla/mux | relative to the main module root, else absolute | none | yes | yes |
| Rust: sqlx, tokio-postgres, diesel, sea-orm; `route` and `method` from the axum and actix-web middleware | relative to the cargo workspace root | yes | yes | yes |
| Node: Drizzle, TypeORM, MikroORM, Knex, Sequelize | absolute | yes | yes | yes; `route` and `method` from the Fastify plugin or `withRequestContext` (Drizzle, TypeORM, MikroORM), and from the Express middleware (Knex, Sequelize) |

The Go and Rust paths are relative to the module or workspace root, which is the repository root
only when the two coincide.
