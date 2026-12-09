# query-doctor-sqlcommenter-rails

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement Active
Record sends, naming the file, line and method in your code that issued it, and the route,
method, controller and action of the request it was sent in.

```shell
bundle add query-doctor-sqlcommenter-rails
```

or, in the Gemfile:

```ruby
gem "query-doctor-sqlcommenter-rails"
```

Nothing else to call: the gem's railtie adds a transformer to `ActiveRecord.query_transformers`.
A query issued at line 10 of `/srv/shop/app/services/report.rb`, inside `Report.author_name`,
reaches Postgres as:

```sql
SELECT "authors".* FROM "authors" WHERE "authors"."id" = $1 LIMIT $2/*db_driver='activerecord',file='%2Fsrv%2Fshop%2Fapp%2Fservices%2Freport.rb%3A10',func_name='Report.author_name'*/
```

That one is a lazy-loaded `belongs_to`: the line that touched `post.author` is the one named.

Prepared statements stay on. Active Record runs the transformers before it looks a statement up
in its prepared statement pool, and the tags are the same on every call from one line, so each
call site prepares its statement once and reuses it.

## What it tags

- `file`: absolute path and line of the first stack frame that is your code. Ruby gives no
  column. Frames from installed gems, Bundler's checkouts, `vendor/`, the Ruby standard library
  and this gem are skipped, as are the scripts that only boot the app (`bin/*`, `Rakefile`,
  `config.ru`, `config/boot.rb`, `config/environment.rb`). A query whose only frames outside
  libraries are those scripts gets no `file`.
- `func_name`: `Class.method` of that frame on Ruby 3.4 and later; on Ruby 3.3 only the method
  name, which is all the backtrace gives. A block is named after the method holding it. Omitted
  at top level, in class bodies and in views, whose compiled methods have generated names; a
  lazy load in a view still gets the template's path and line as `file`.
- `db_driver`: always `activerecord`.
- `route`, `method`, `controller` and `action`: see [Request keys](#request-keys).

The frames are chosen by this gem, not by `Rails.backtrace_cleaner`, which drops `spec/` and
`db/`.

A write Active Record holds until the commit, such as the `updated_at` of a `belongs_to` parent
with `touch: true`, names the line that commits: the line that opened the `transaction` block.

A query sent with `load_async` or an `async_*` method names the line that scheduled it and carries
that request's keys, though Active Record runs it on a thread of its own pool.

Values are encoded the way the Node packages in this repository encode them, and the keys are
sorted. A statement that already ends in a comment is sent unchanged. A trailing `;` stays after
the comment.

## Request keys

A statement sent while a controller action runs also carries:

- `route`: the matched route's pattern as `bin/rails routes` prints it, such as
  `/posts/:id(.:format)`, from `request.route_uri_pattern`, with any `namespace` or `scope` in
  it: `/admin/posts/:id(.:format)`. Never the request path.
- `method`: `request.request_method`, after a `_method` override. A HEAD request, which Rails
  serves with the GET route, stays `HEAD`.
- `controller` and `action`: `controller_name` and `action_name`, the values Rails' own query log
  tags send (`posts` for `Admin::PostsController`).

```sql
SELECT "posts".* FROM "posts" WHERE "posts"."id" = $1 LIMIT $2/*action='show',controller='posts',db_driver='activerecord',file='%2Fsrv%2Fshop%2Fapp%2Fservices%2Freport.rb%3A6',func_name='Report.title_of',method='GET',route='%2Fposts%2F%3Aid(.%3Aformat)'*/
```

They come from the controller Rails records in `ActiveSupport::ExecutionContext` for its own query
log tags. Rails records it for every action of a controller built on `ActionController::Base` or
`ActionController::API`, whether or not query log tags are on, and clears it when the request
ends. `ExecutionContext` is internal to Rails (`:nodoc:`); it is the same on Rails 7.2, 8.0 and
8.1.

A statement sent in a request but outside a controller action carries only `method`: one sent by
middleware before the router has picked a route, by a Rack app mounted in the routes, or while
Rails answers a request no route matches. Nothing of the request's path or query string is sent.
The gem's railtie puts a middleware first in the app's stack to read the method. A statement
outside any request carries none of the four: a job, a console, a rake task, a test with no
request.

An error page that `config.exceptions_app` renders through the routes carries its own route, such
as `/404(.:format)`, also after an action raised.

In a mounted engine the route starts with the pattern the engine is mounted at:
`/blog/posts/:id(.:format)` for `/blog/posts/2` with the engine mounted at `/blog`, where
`bin/rails routes` lists `/posts/:id(.:format)` under the engine. The engine's router replaces the
route that mounted it, so the gem prepends `Rails::Engine#call` to keep the mount's pattern.

Prepared statements stay on. Every request that matches one route sends the same four values, so
a call site sends one statement text per route and prepares it once on each connection. Before a
controller runs, it sends one per method.

## Apps that use query log tags

Rails' own query log tags (`config.active_record.query_log_tags_enabled`) append a comment of
their own, and Query Doctor reads only the last comment. When an app has them on, this gem adds
its tags to Rails' list instead, so `application`, `controller`, `action` and the rest share one
comment with `file`. Of the request keys, it adds only those the app's list lacks, so a key Rails
already sends, such as its own `controller`, is not sent twice. Rails then encodes the values, escaping `!`, `'`, `(`, `)` and `*` as well;
they decode to the same text. A tag whose value is empty is left out, as Rails leaves out one
whose value is nil; Rails alone would send it as `key=''`. Rails also turns prepared statements off whenever query log tags
are on; that comes with Rails' tags, not with this gem.

With query log tags on, the gem raises at boot unless:

- `config.active_record.query_log_tags_format` is `:sqlcommenter`, the default from
  `load_defaults 7.1` on;
- `config.active_record.query_log_tags_prepend_comment` is off, since Query Doctor reads only a
  comment at the end of a statement;
- `config.active_record.cache_query_log_tags` is off, since a cached comment would give every
  statement in a request the first one's `file`.

## Versions

Tested against Postgres 17 on Rails 7.2 (Ruby 3.3), 8.0 (Ruby 3.4) and 8.1 (Ruby 4.0).

## Tests

```shell
bundle install
bundle exec rake test
```

`RAILS_VERSION=8.0` picks another Rails series. The end-to-end tests need a Postgres with
`pg_stat_statements` loaded, named in `SQLCOMMENTER_PG` as `user:password@host:port/db`; without
it they are skipped, or fail when `SQLCOMMENTER_REQUIRE_PG` is set, as CI sets it. They run
against the app in `dummy/`, kept outside `test/` so its paths read as app code.
