// Copyright 2020 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

const {context, createContextKey, isSpanContextValid, trace} = require('@opentelemetry/api');

// The key @opentelemetry/core's suppressTracing() sets. createContextKey is
// Symbol.for(description), so this is the same key without importing core.
const SUPPRESS_TRACING_KEY = createContextKey('OpenTelemetry SDK Context Key SUPPRESS_TRACING');

/**
 * Adds the W3C `traceparent` and `tracestate` of the active span, the values
 * @opentelemetry/core's W3C propagator injects, using the API alone, so the
 * package loads whether or not core is installed.
 */
exports.addW3CTraceContext = function(comments) {
    const ctx = context.active();
    const spanContext = trace.getSpanContext(ctx);
    if (!spanContext || ctx.getValue(SUPPRESS_TRACING_KEY) === true || !isSpanContextValid(spanContext))
        return;
    const flags = (spanContext.traceFlags & 0xff).toString(16).padStart(2, '0');
    comments.traceparent = `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
    if (spanContext.traceState)
        comments.tracestate = spanContext.traceState.serialize();
};
