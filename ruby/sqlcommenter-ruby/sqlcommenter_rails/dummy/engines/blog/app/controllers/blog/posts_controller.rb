# frozen_string_literal: true

module Blog
  class PostsController < ActionController::Base
    def show
      render plain: Report.title_of(params[:id])
    end
  end
end
