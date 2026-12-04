# sqlcommenter_rails

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement Active
Record sends, naming the file, line and method in your code that issued it.

```ruby
# Gemfile
gem "sqlcommenter_rails", git: "https://github.com/Query-Doctor/sqlcommenter.git", glob: "ruby/sqlcommenter-ruby/sqlcommenter_rails/*.gemspec"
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

The frames are chosen by this gem, not by `Rails.backtrace_cleaner`, which drops `spec/` and
`db/`.

Values are encoded the way the Node packages in this repository encode them, and the keys are
sorted. A statement that already ends in a comment is sent unchanged. A trailing `;` stays after
the comment.

## Apps that use query log tags

Rails' own query log tags (`config.active_record.query_log_tags_enabled`) append a comment of
their own, and Query Doctor reads only the last comment. When an app has them on, this gem adds
its tags to Rails' list instead, so `application`, `controller`, `action` and the rest share one
comment with `file`. Rails then encodes the values, escaping `!`, `'`, `(`, `)` and `*` as well;
they decode to the same text. Rails also turns prepared statements off whenever query log tags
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
it they are skipped. They run against the app in `dummy/`, kept outside `test/` so its paths read
as app code.
