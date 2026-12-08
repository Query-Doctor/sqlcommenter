// Copyright 2019 Google LLC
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

"use strict";

const { wrapMainKnex } = require('../index');
const chai = require("chai");
const { context, createTraceState, trace } = require('@opentelemetry/api');
const { NodeTracerProvider } = require('@opentelemetry/node');
const { AsyncHooksContextManager } = require('@opentelemetry/context-async-hooks');
const { InMemorySpanExporter, SimpleSpanProcessor } = require('@opentelemetry/tracing');

const expect = chai.expect;

describe("Comments for Knex", () => {

    let fakeKnex = {
        Client: {
            prototype: {
                config: { connection: { database: 'fake' }, client: 'fakesql' },
                version: 'fake-server:0.0.X',
                query: (conn, obj) => {
                    return Promise.resolve(obj); // simply returns a resolved promise for inspection.
                }
            }
        },
        VERSION: () => {
            return 'fake:0.0.1';
        }
    };

    before(() => {
        wrapMainKnex(fakeKnex, { file: false, func_name: false, db_driver: true })
    });

    describe("Cases", () => {

        it("should add comment to generated sql", () => {

            const want = "SELECT CURRENT_TIMESTAMP /*db_driver='knex%3Afake%3A0.0.1'*/";
            const obj = { sql: 'SELECT CURRENT_TIMESTAMP' };

            return fakeKnex.Client.prototype.query(null, obj).then(({ sql }) => {
                expect(sql).equals(want);
            });
        });

        it("should NOT affix comments to statements ending in a comment", async () => {

            const query = 'SELECT * FROM people /* existing */';

            expect(await fakeKnex.Client.prototype.query(null, query)).to.equal(query);
        });

        it("should add expected database/driver properties", () => {
            const want = [
                "db_driver",
            ];
            return fakeKnex.Client.prototype.query(null, 'SELECT * from foo').then(({ sql }) => {
                want.forEach((key) => {
                    expect(sql.indexOf(key)).to.be.gt(-1);
                });
            });
        });

        it("should deterministically sort keys alphabetically", () => {
            const want = "SELECT * from foo /*db_driver='knex%3Afake%3A0.0.1'*/";
            return fakeKnex.Client.prototype.query(null, { sql: 'SELECT * from foo' }).then(({ sql }) => {
                expect(sql).equals(want);
            });
        });

        it("chaining and repeated calls should NOT indefinitely chain SQL", () => {

            const want = "SELECT * from foo /*db_driver='knex%3Afake%3A0.0.1'*/";

            const obj = { sql: 'SELECT * from foo' };

            return fakeKnex.Client.prototype.query(null, obj)
                .then((a) => fakeKnex.Client.prototype.query(null, a))
                .then((b) => fakeKnex.Client.prototype.query(null, b))
                .then((c) => fakeKnex.Client.prototype.query(null, c))
                .then((d) => {
                    expect(d.sql).equals(want);
                });

        });
    });
});


describe("With OpenTelemetry tracing", () => {

    let fakeKnex = {
        Client: {
            prototype: {
                config: { connection: { database: 'fake' }, client: 'fakesql' },
                version: 'fake-server:0.0.X',
                query: (conn, obj) => {
                    return Promise.resolve(obj); // simply returns a resolved promise for inspection.
                }
            }
        },
        VERSION: () => {
            return 'fake:0.0.1';
        }
    };

    // Load OpenTelemetry components
    const provider = new NodeTracerProvider();
    const memoryExporter = new InMemorySpanExporter();
    const spanProcessor = new SimpleSpanProcessor(memoryExporter);
    provider.addSpanProcessor(spanProcessor);
    const tracer = provider.getTracer('default');
    trace.setGlobalTracerProvider(provider);
    let contextManager;

    before(() => {
        contextManager = new AsyncHooksContextManager();
        context.setGlobalContextManager(contextManager.enable());
        wrapMainKnex(fakeKnex, { file: false, func_name: false, db_driver: true, traceparent: true, tracestate: true }, { TraceProvider: "" });
    });

    after(() => {
        memoryExporter.reset();
        context.disable();
    });

    it('Starting an OpenTelemetry trace should produce `traceparent`', (done) => {
        const rootSpan = tracer.startSpan('rootSpan');
        context.with(trace.setSpan(context.active(), rootSpan), async () => {
            const obj = { sql: 'SELECT * FROM foo' };
            fakeKnex.Client.prototype.query(null, obj).then((got) => {
                const augmentedSQL = got.sql;
                const wantSQL = `SELECT * FROM foo /*db_driver='knex%3Afake%3A0.0.1',traceparent='00-${rootSpan.spanContext().traceId}-${rootSpan.spanContext().spanId}-01'*/`;
                console.log(augmentedSQL);
                expect(augmentedSQL).equals(wantSQL);
                rootSpan.end();
                done();
            });
        });
    });

    it('A span context with a trace state should produce `tracestate`', async () => {
        const spanContext = {
            traceId: '5bd66ef5095369c7b0d1f8f4bd33716a',
            spanId: 'c532cb4098ac3dd2',
            traceFlags: 1,
            traceState: createTraceState('congo=t61rcWkgMzE,rojo=00f067aa0ba902b7'),
        };
        const got = await context.with(trace.setSpanContext(context.active(), spanContext), () =>
            fakeKnex.Client.prototype.query(null, { sql: 'SELECT * FROM foo' }));
        expect(got.sql).equals("SELECT * FROM foo /*db_driver='knex%3Afake%3A0.0.1',traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01',tracestate='congo%3Dt61rcWkgMzE%2Crojo%3D00f067aa0ba902b7'*/");
    });

    it('An empty trace state sends no `tracestate`', async () => {
        const spanContext = {
            traceId: '5bd66ef5095369c7b0d1f8f4bd33716a',
            spanId: 'c532cb4098ac3dd2',
            traceFlags: 1,
            traceState: createTraceState(''),
        };
        const got = await context.with(trace.setSpanContext(context.active(), spanContext), () =>
            fakeKnex.Client.prototype.query(null, { sql: 'SELECT * FROM foo' }));
        expect(got.sql).equals("SELECT * FROM foo /*db_driver='knex%3Afake%3A0.0.1',traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01'*/");
    });
});
