package com.querydoctor.sqlcommenter.hibernate;

import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.util.Optional;
import org.hibernate.engine.spi.EntityEntry;
import org.hibernate.engine.spi.EntityEntryExtraState;
import org.hibernate.engine.spi.SharedSessionContractImplementor;
import org.hibernate.event.spi.AbstractEvent;
import org.hibernate.event.spi.DeleteContext;
import org.hibernate.event.spi.DeleteEvent;
import org.hibernate.event.spi.DeleteEventListener;
import org.hibernate.event.spi.EventSource;
import org.hibernate.event.spi.MergeContext;
import org.hibernate.event.spi.MergeEvent;
import org.hibernate.event.spi.MergeEventListener;
import org.hibernate.event.spi.PersistContext;
import org.hibernate.event.spi.PersistEvent;
import org.hibernate.event.spi.PersistEventListener;
import org.hibernate.event.spi.PostDeleteEvent;
import org.hibernate.event.spi.PostDeleteEventListener;
import org.hibernate.event.spi.PostInsertEvent;
import org.hibernate.event.spi.PostInsertEventListener;
import org.hibernate.event.spi.PostUpdateEvent;
import org.hibernate.event.spi.PostUpdateEventListener;
import org.hibernate.event.spi.PreDeleteEvent;
import org.hibernate.event.spi.PreDeleteEventListener;
import org.hibernate.event.spi.PreInsertEvent;
import org.hibernate.event.spi.PreInsertEventListener;
import org.hibernate.event.spi.PreUpdateEvent;
import org.hibernate.event.spi.PreUpdateEventListener;
import org.hibernate.persister.entity.EntityPersister;

/**
 * Tags a write Hibernate holds until it flushes with the line that asked for it.
 *
 * <p>{@code persist}, {@code merge} and {@code remove} queue the INSERT, UPDATE or DELETE; a flush
 * sends it later, at commit or before a query. The stack at that point holds the commit, which in
 * a {@code @Transactional} service is a Spring proxy, so its first app frame is whoever called the
 * service. This records the call site on the entity when the write is queued and hands it to the
 * inspector while the flush executes that entity's write.
 *
 * <p>An UPDATE found by dirty checking, with no merge, has no such call: it keeps the line that
 * flushed it.
 */
final class DeferredWrites {
  private DeferredWrites() {}

  /** The call site of the entity write being executed on this thread, set around the action. */
  static final ThreadLocal<Caller> EXECUTING = new ThreadLocal<>();

  private static final StackWalker WALKER = StackWalker.getInstance();

  // The write actions Hibernate runs at flush; a statement outside one never takes the site.
  private static final String ACTIONS = "org.hibernate.action.internal.Entity";

  /** The call site that queued the write the current statement sends, if it was recorded. */
  static Optional<Caller> current() {
    Caller caller = EXECUTING.get();
    if (caller == null) return Optional.empty();
    if (!WALKER.walk(frames -> frames.anyMatch(frame -> frame.getClassName().startsWith(ACTIONS)))) {
      // Left behind by a write that threw before its post event.
      EXECUTING.remove();
      return Optional.empty();
    }
    return Optional.of(caller);
  }

  /** The call site recorded on an entity's entry, until its write executes. */
  static final class Site implements EntityEntryExtraState {
    Caller caller;
    private EntityEntryExtraState next;

    @Override
    public void addExtraState(EntityEntryExtraState extraState) {
      if (next == null) next = extraState;
      else next.addExtraState(extraState);
    }

    @Override
    public <T extends EntityEntryExtraState> T getExtraState(Class<T> type) {
      if (next == null) return null;
      if (type.isInstance(next)) return type.cast(next);
      return next.getExtraState(type);
    }

    static Site of(EntityEntry entry) {
      Site site = entry.getExtraState(Site.class);
      if (site == null) {
        site = new Site();
        entry.addExtraState(site);
      }
      return site;
    }
  }

  // Hibernate 7 declares AbstractEvent.getSession() returning SharedSessionContractImplementor,
  // Hibernate 6 returning EventSource, so a direct call compiled against one breaks on the other.
  private static final MethodHandle SESSION = sessionOf();

  private static MethodHandle sessionOf() {
    MethodType wanted = MethodType.methodType(SharedSessionContractImplementor.class, AbstractEvent.class);
    for (Class<?> returned : new Class<?>[] {SharedSessionContractImplementor.class, EventSource.class}) {
      try {
        return MethodHandles.publicLookup()
            .findVirtual(AbstractEvent.class, "getSession", MethodType.methodType(returned))
            .asType(wanted);
      } catch (NoSuchMethodException | IllegalAccessException e) {
        // Try the other version's signature.
      }
    }
    return null;
  }

  private static EntityEntry entry(AbstractEvent event, Object entity) {
    if (SESSION == null || entity == null) return null;
    try {
      SharedSessionContractImplementor session = (SharedSessionContractImplementor) SESSION.invoke(event);
      return session.getPersistenceContextInternal().getEntry(entity);
    } catch (Throwable e) {
      return null;
    }
  }

  /** Records the queuing call site, and hands it over while the write executes. */
  static final class Listener
      implements PersistEventListener,
          MergeEventListener,
          DeleteEventListener,
          PreInsertEventListener,
          PreUpdateEventListener,
          PreDeleteEventListener,
          PostInsertEventListener,
          PostUpdateEventListener,
          PostDeleteEventListener {

    // The first call that queues the write names it; a later persist of a managed entity is a no-op.
    private static void record(EventSource session, Object entity, boolean pendingInsertOnly) {
      try {
        EntityEntry entry = session.getPersistenceContextInternal().getEntry(entity);
        if (entry == null || (pendingInsertOnly && entry.isExistsInDatabase())) return;
        Site site = Site.of(entry);
        if (site.caller == null) site.caller = CallerFinder.find().orElse(null);
      } catch (RuntimeException e) {
        // A tag is never worth failing the write over; the flush line is used instead.
      }
    }

    private static void execute(AbstractEvent event, Object entity) {
      EntityEntry entry = entry(event, entity);
      Site site = entry == null ? null : entry.getExtraState(Site.class);
      if (site == null || site.caller == null) {
        EXECUTING.remove();
      } else {
        EXECUTING.set(site.caller);
        // Consumed: a later write to this entity was asked for somewhere else.
        site.caller = null;
      }
    }

    @Override
    public void onPersist(PersistEvent event) {
      // An identity insert has already run, tagged by the stack; nothing is left to record.
      record(event.getSession(), event.getObject(), true);
    }

    @Override
    public void onPersist(PersistEvent event, PersistContext context) {
      onPersist(event);
    }

    @Override
    public void onMerge(MergeEvent event) {
      if (event.getResult() != null) record(event.getSession(), event.getResult(), false);
    }

    @Override
    public void onMerge(MergeEvent event, MergeContext context) {
      onMerge(event);
    }

    @Override
    public void onDelete(DeleteEvent event) {
      EventSource session = event.getSession();
      Object entity = event.getObject();
      try {
        entity = session.getPersistenceContextInternal().unproxy(entity);
      } catch (RuntimeException e) {
        // Not a proxy this context can resolve: look the object up as it is.
      }
      record(session, entity, false);
    }

    @Override
    public void onDelete(DeleteEvent event, DeleteContext context) {
      onDelete(event);
    }

    @Override
    public boolean onPreInsert(PreInsertEvent event) {
      execute(event, event.getEntity());
      return false;
    }

    @Override
    public boolean onPreUpdate(PreUpdateEvent event) {
      execute(event, event.getEntity());
      return false;
    }

    @Override
    public boolean onPreDelete(PreDeleteEvent event) {
      execute(event, event.getEntity());
      return false;
    }

    @Override
    public void onPostInsert(PostInsertEvent event) {
      EXECUTING.remove();
    }

    @Override
    public void onPostUpdate(PostUpdateEvent event) {
      EXECUTING.remove();
    }

    @Override
    public void onPostDelete(PostDeleteEvent event) {
      EXECUTING.remove();
    }

    // Abstract in Hibernate 6, a default in 7.
    public boolean requiresPostCommitHandling(EntityPersister persister) {
      return false;
    }
  }
}
