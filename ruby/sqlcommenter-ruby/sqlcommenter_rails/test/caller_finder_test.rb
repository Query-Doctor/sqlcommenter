# frozen_string_literal: true

require_relative "test_helper"

class CallerFinderTest < Minitest::Test
  ROOT = "/srv/app"
  GEMS = "/usr/local/bundle/gems"
  OWN = "/usr/local/bundle/gems/query-doctor-sqlcommenter-rails-1.0.0/lib/"

  def finder
    SqlcommenterRails::CallerFinder.new(root: ROOT, library_dirs: [GEMS, "/usr/local/lib/ruby/4.0.0", OWN])
  end

  def at(path, line = 1, label = "Report#titles")
    FakeLocation.new(path, line, label)
  end

  def test_skips_library_frames_and_names_the_first_app_frame
    found = finder.find([
      at("#{OWN}sqlcommenter_rails/transformer.rb", 20, "SqlcommenterRails::Transformer#call"),
      at("#{GEMS}/activerecord-8.1.4.1/lib/active_record/relation.rb", 300, "ActiveRecord::Relation#load"),
      at("/usr/local/lib/ruby/4.0.0/monitor.rb", 201, "Monitor#synchronize"),
      at("<internal:kernel>", 90, "Kernel#tap"),
      at("#{ROOT}/app/services/report.rb", 3, "Report.titles"),
      at("#{ROOT}/app/controllers/reports_controller.rb", 5, "ReportsController#index"),
    ])
    assert_equal "/srv/app/app/services/report.rb:3", found.file
    assert_equal "Report.titles", found.func_name
  end

  def test_keeps_an_absolute_path_outside_the_app_root
    found = finder.find([at("/opt/engines/billing/app/models/invoice.rb", 9, "Invoice#total")])
    assert_equal "/opt/engines/billing/app/models/invoice.rb:9", found.file
  end

  def test_spec_and_test_files_are_app_code
    assert_equal "/srv/app/spec/models/post_spec.rb:4", finder.find([at("#{ROOT}/spec/models/post_spec.rb", 4, "block (2 levels) in <top (required)>")]).file
    assert_equal "/srv/app/test/models/post_test.rb:7", finder.find([at("#{ROOT}/test/models/post_test.rb", 7, "PostTest#test_title")]).file
  end

  def test_db_seeds_and_initializers_are_app_code
    assert_equal "/srv/app/db/seeds.rb:2", finder.find([at("#{ROOT}/db/seeds.rb", 2, "<top (required)>")]).file
    assert_equal "/srv/app/config/initializers/cache.rb:3", finder.find([at("#{ROOT}/config/initializers/cache.rb", 3, "<top (required)>")]).file
  end

  def test_entry_scripts_are_not_app_code
    %w[bin/rails bin/jobs Rakefile config.ru config/boot.rb config/environment.rb].each do |entry|
      assert_nil finder.find([at("#{ROOT}/#{entry}", 5, "<main>")]), entry
    end
  end

  def test_vendored_and_eval_frames_are_not_app_code
    assert_nil finder.find([
      at("#{ROOT}/vendor/bundle/ruby/4.0.0/gems/pg-1.6.0/lib/pg.rb", 1),
      at("(eval at #{ROOT}/app/models/post.rb:3)", 1),
    ])
  end

  def test_no_app_frame_finds_nothing
    assert_nil finder.find([at("#{GEMS}/railties-8.1.4.1/lib/rails/commands.rb", 18)])
  end

  def test_a_sibling_directory_sharing_the_root_prefix_has_no_boot_scripts
    assert_equal "/srv/app-old/bin/setup:1", finder.find([at("/srv/app-old/bin/setup")]).file
  end
end

class FuncNameTest < Minitest::Test
  def func_name(label)
    SqlcommenterRails::CallerFinder.func_name(label)
  end

  def test_ruby_3_4_labels_carry_the_class
    assert_equal "Report.titles", func_name("Report.titles")
    assert_equal "Report.titles", func_name("Report#titles")
    assert_equal "Report.publish!", func_name("Admin::Reports::Report#publish!")
  end

  def test_older_rubies_give_the_bare_method_name
    assert_equal "titles", func_name("titles")
  end

  def test_rescue_and_ensure_bodies_belong_to_their_method
    assert_equal "Report.titles", func_name("rescue in Report#titles")
    assert_equal "Report.titles", func_name("ensure in Report#titles")
  end

  def test_a_block_is_named_after_the_method_that_holds_it
    assert_equal "Report.titles", func_name("block in Report#titles")
    assert_equal "Report.titles", func_name("block (2 levels) in Report.titles")
    assert_equal "Report.titles", func_name("rescue in block in Report#titles")
    assert_equal "titles", func_name("block in titles")
  end

  def test_top_level_and_class_bodies_have_no_name
    ["<top (required)>", "<main>", "<class:Report>", "<module:Admin>", "block in <top (required)>",
     "block (2 levels) in <class:Report>", nil].each do |label|
      assert_nil func_name(label), label.inspect
    end
  end

  def test_compiled_templates_have_no_name
    assert_nil func_name("_app_views_reports_author_html_erb__1677730383576462605_3648")
    assert_nil func_name("ActionView::Base#_app_views_posts_index_html_erb___4189_2280")
    assert_nil func_name("block in _app_views_posts_index_html_erb__4189_2280")
  end

  def test_anonymous_classes_have_no_name
    assert_nil func_name("#<Class:0x000071d0>#call")
  end
end
