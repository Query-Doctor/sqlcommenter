# frozen_string_literal: true

class PostsController < ApplicationController
  skip_forgery_protection
  before_action(only: :show) { Rendezvous.wait }

  def show
    render plain: Report.title_of(params[:id])
  end

  # Reads only, like show, so the rows stay as the other tests expect them.
  def update
    render plain: Report.title_of(params[:id])
  end

  def titles
    titles = Report.titles_later(params[:author_id])
    Rendezvous.wait
    render plain: titles.map(&:title).sort.join(",")
  end
end
