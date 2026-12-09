# frozen_string_literal: true

module Admin
  class PostsController < ApplicationController
    def show
      render plain: Report.title_of(params[:id])
    end
  end
end
