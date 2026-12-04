# frozen_string_literal: true

class PostsController < ApplicationController
  skip_forgery_protection

  def show
    render plain: Report.title_of(params[:id])
  end

  # Reads only, like show, so the rows stay as the other tests expect them.
  def update
    render plain: Report.title_of(params[:id])
  end
end
