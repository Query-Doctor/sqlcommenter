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

let sequelize_version = require('sequelize').version;
/* c8 ignore next 3 */
if (!sequelize_version)
    sequelize_version = require('sequelize/package').version;

const { wrapSequelize } = require('../index');
const chai = require("chai");
const expect = chai.expect;
const seq_version = require('sequelize').version;
const { context, createTraceState, trace } = require('@opentelemetry/api');
const { NodeTracerProvider } = require('@opentelemetry/node');
const { AsyncHooksContextManager } = require('@opentelemetry/context-async-hooks');
const { InMemorySpanExporter, SimpleSpanProcessor } = require('@opentelemetry/tracing');

const createFakeSequelize = () => {
    return {
        dialect: {
            Query: {
                prototype: {
                    run: (sql, options) => {
                        return Promise.resolve(sql);
                    },
                    sequelize: {
                        config: {
                            database: 'fake', client: 'fakesql',
                        },
                        options: {
                            databaseVersion: 'fakesql-server:0.0.X',
                            dialect: 'fakesql',
                            timezone: '+00:00',
                        },
                    },
                },
            },
        },
    };
}

describe("Comments for Sequelize", () => {

    const fakeSequelize = createFakeSequelize();

    before(() => {
        wrapSequelize(fakeSequelize, { file: false, func_name: false, client_timezone: true, db_driver: true });
    });

    after(() => {
    });

    describe("Cases", () => {

        it("should add comment to generated sql", () => {

            const want = `SELECT * FROM foo /*client_timezone='%2B00%3A00',db_driver='sequelize%3A${seq_version}'*/`;
            const query = 'SELECT * FROM foo';

            return fakeSequelize.dialect.Query.prototype.run(query).then((sql) => {
                expect(sql).equals(want);
            });
        });

        it("should NOT affix comments to statements ending in a comment", async () => {

            const q = 'SELECT * FROM people /* existing */';

            expect(await fakeSequelize.dialect.Query.prototype.run(q)).to.equal(q);
        });

        it("should add expected database/driver properties", () => {
            const want = [
                "db_driver",
                "client_timezone"
            ];
            return fakeSequelize.dialect.Query.prototype.run('SELECT * FROM foo').then((sql) => {
                want.forEach((key) => {
                    expect(sql.indexOf(key)).to.be.gt(-1);
                });
            });
        });

        it("should deterministically sort keys alphabetically", () => {
            const want = `SELECT * FROM foo /*client_timezone='%2B00%3A00',db_driver='sequelize%3A${seq_version}'*/`;
            return fakeSequelize.dialect.Query.prototype.run('SELECT * FROM foo').then((got) => {
                expect(got).equals(want);
            });
        });

        it("chaining and repeated calls should NOT indefinitely chain SQL", (done) => {

            const want = `SELECT * FROM foo /*client_timezone='%2B00%3A00',db_driver='sequelize%3A${seq_version}'*/`;

            const sql = 'SELECT * FROM foo';

            fakeSequelize.dialect.Query.prototype.run(sql)
                .then((a) => fakeSequelize.dialect.Query.prototype.run(a))
                .then((b) => fakeSequelize.dialect.Query.prototype.run(b))
                .then((c) => fakeSequelize.dialect.Query.prototype.run(c))
                .then((d) => {
                    expect(d).equals(want);
                    done();
                });
        });
    });
});

describe("Excluding all variables", () => {

    const fakeSequelize = createFakeSequelize();

    before(() => {
        wrapSequelize(fakeSequelize, { file: false, func_name: false, non_existent: true });
    });

    after(() => {
    });

    it("when all variables are excluded, no comment should be generated", () => {
        // Allow a re-wrap.
        fakeSequelize.___alreadySQLCommenterWrapped___ = false;
        wrapSequelize(fakeSequelize, { file: false, func_name: false, foo: true });

        const want = `SELECT * FROM foo`;
        const sql = `SELECT * FROM foo`;

        return fakeSequelize.dialect.Query.prototype.run(sql).then((got) => {
            expect(got).equals(want);
        });
    });
});

describe("With OpenTelemetry tracing", () => {

    const fakeSequelize = createFakeSequelize();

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
        wrapSequelize(fakeSequelize, { file: false, func_name: false, traceparent: true, tracestate: true }, { TraceProvider: "OpenTelemetry" });
    });

    after(() => {
        memoryExporter.reset();
        context.disable();
    });

    it('Starting an OpenTelemetry trace should produce `traceparent`', (done) => {
        const rootSpan = tracer.startSpan('rootSpan');

        context.with(trace.setSpan(context.active(), rootSpan), async () => {
            const sql = 'SELECT * FROM foo';
            let augmentedSQL = await fakeSequelize.dialect.Query.prototype.run(sql);
            const wantSQL = `SELECT * FROM foo /*traceparent='00-${rootSpan.spanContext().traceId}-${rootSpan.spanContext().spanId}-01'*/`;
            expect(augmentedSQL).equals(wantSQL);
            rootSpan.end();
            done();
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
            fakeSequelize.dialect.Query.prototype.run('SELECT * FROM foo'));
        expect(got).equals("SELECT * FROM foo /*traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01',tracestate='congo%3Dt61rcWkgMzE%2Crojo%3D00f067aa0ba902b7'*/");
    });

    it('An empty trace state sends no `tracestate`', async () => {
        const spanContext = {
            traceId: '5bd66ef5095369c7b0d1f8f4bd33716a',
            spanId: 'c532cb4098ac3dd2',
            traceFlags: 1,
            traceState: createTraceState(''),
        };
        const got = await context.with(trace.setSpanContext(context.active(), spanContext), () =>
            fakeSequelize.dialect.Query.prototype.run('SELECT * FROM foo'));
        expect(got).equals("SELECT * FROM foo /*traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01'*/");
    });
});
