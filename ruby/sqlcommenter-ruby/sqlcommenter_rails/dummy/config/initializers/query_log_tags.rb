# frozen_string_literal: true

# Set in an initializer, which runs after every railtie's initializers: when query log tags are
# on, the package's tags must survive it.
Rails.application.config.active_record.query_log_tags = [:application, { team: "billing" }]
