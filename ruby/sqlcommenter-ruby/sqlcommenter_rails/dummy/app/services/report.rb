# frozen_string_literal: true

# Each method issues one statement from a known line; the tests assert that line.
class Report
  def self.titled(title)
    Post.where(title: title).to_a
  end

  def self.title_of(id)
    Post.find(id).title
  end

  def self.author_name(post)
    post.author.name
  end

  def self.raw_count
    ActiveRecord::Base.connection.select_value("SELECT count(*) AS raw_count FROM posts;")
  end

  def self.already_commented
    ActiveRecord::Base.connection.select_value("SELECT 1 AS already_commented /* mine */")
  end
end
