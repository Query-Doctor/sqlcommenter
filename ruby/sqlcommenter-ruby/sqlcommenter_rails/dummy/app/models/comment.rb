# frozen_string_literal: true

class Comment < ApplicationRecord
  # The post's updated_at is written at commit, not at save: the write a transaction defers.
  belongs_to :post, touch: true
end
