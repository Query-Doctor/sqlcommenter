# frozen_string_literal: true

# Set in an initializer, which runs after every railtie's initializers: when query log tags are
# on, the package's tags must survive it. `controller` stays Rails' own; the package adds the
# request keys the list lacks.
Rails.application.config.active_record.query_log_tags = [:application, :controller, { team: "billing" }]
