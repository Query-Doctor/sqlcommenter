package com.querydoctor.sqlcommenter.hibernate;

import org.hibernate.boot.Metadata;
import org.hibernate.boot.spi.BootstrapContext;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.hibernate.event.service.spi.EventListenerRegistry;
import org.hibernate.event.spi.EventType;
import org.hibernate.integrator.spi.Integrator;
import org.hibernate.service.spi.SessionFactoryServiceRegistry;

/**
 * Lets a write Hibernate sends at flush name the line that called persist, merge or remove (see
 * {@link DeferredWrites}). Hibernate finds it through {@code META-INF/services}; it does nothing on
 * a factory whose statement inspector is not {@link SqlCommenterStatementInspector}.
 */
public final class SqlCommenterIntegrator implements Integrator {
  @Override
  public void integrate(
      Metadata metadata, BootstrapContext bootstrapContext, SessionFactoryImplementor factory) {
    if (!(factory.getSessionFactoryOptions().getStatementInspector()
        instanceof SqlCommenterStatementInspector)) return;
    EventListenerRegistry registry =
        factory.getServiceRegistry().getService(EventListenerRegistry.class);
    if (registry == null) return;
    DeferredWrites.Listener listener = new DeferredWrites.Listener();
    registry.appendListeners(EventType.PERSIST, listener);
    registry.appendListeners(EventType.MERGE, listener);
    registry.appendListeners(EventType.DELETE, listener);
    registry.appendListeners(EventType.PRE_INSERT, listener);
    registry.appendListeners(EventType.PRE_UPDATE, listener);
    registry.appendListeners(EventType.PRE_DELETE, listener);
    registry.appendListeners(EventType.POST_INSERT, listener);
    registry.appendListeners(EventType.POST_UPDATE, listener);
    registry.appendListeners(EventType.POST_DELETE, listener);
  }

  // Abstract in Hibernate 6.
  @Override
  public void disintegrate(
      SessionFactoryImplementor factory, SessionFactoryServiceRegistry serviceRegistry) {}
}
