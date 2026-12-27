/**
 * A large file indexes in the time its size asks for: what the wasm extractor and the extractors without a grammar read, and the pass that links events.
 * See large-file-project.ts for what these cases pin.
 */

import { describe, it, expect } from 'vitest';
import { ALLOWED_MS, MB, each, fill, inFile, index, into, named } from './large-file-project';

describe('a large file indexes in the time its size asks for: what the wasm extractor and the extractors without a grammar read, and the pass that links events', () => {
  it('ArkTS components: each decorator on the struct under it', async () => {
    const { text, count } = fill(2 * MB, (i) => `@Component\nstruct View${i} {\n  @State count: number = ${i}\n  build() {\n    Column() {\n      Text('x${i}')\n      View${i ? i - 1 : 0}()\n    }\n  }\n}\n\n`);
    expect(await index({ 'src/big.ets': text })).toBeLessThan(ALLOWED_MS);
    expect(inFile('src/big.ets', 'struct')).toHaveLength(count);
    for (const i of [0, 5, count - 1]) expect(named('src/big.ets', `View${i}`).decorators, `View${i}`).toEqual(['Component']);
    expect(into(named('src/big.ets', 'View5'), 'instantiates')).toEqual(['instantiates from build']);
  });

  it('Liquid markup: each tag on its own line and column', async () => {
    const { text, count } = fill(2 * MB, (i) => `{% render 'snippet${i % 50}', value: product.title %}\n{{ product.title | append: '${i}' }}\n{% assign v${i} = product.price | times: ${i} %}\n`);
    expect(await index({ 'sections/big.liquid': text })).toBeLessThan(ALLOWED_MS);
    const renders = inFile('sections/big.liquid', 'component');
    expect(renders).toHaveLength(count);
    // The k-th `render` opens line 3k + 1.
    for (const k of [0, 7, Math.floor(count / 2), count - 1]) {
      const at = renders.filter((n) => n.startLine === 3 * k + 1);
      expect(at.map((n) => [n.name, n.startColumn]), `render ${k}`).toEqual([[`snippet${k % 50}`, 0]]);
    }
    expect(named('sections/big.liquid', `v${count - 1}`, 'variable').startLine).toBe(3 * (count - 1) + 3);
  });

  it('a VB.NET module followed by nothing but comment lines', async () => {
    const comments = fill(2.5 * MB, (i) => `' a line of commentary, number ${i}\n`).text;
    const text = `Public Module Big\n  Public Function Helper(x As Integer) As Integer\n    Return x\n  End Function\n\n  Public Function Use() As Integer\n    Return Helper(1)\n  End Function\nEnd Module\n${comments}`;
    expect(await index({ 'src/Big.vb': text })).toBeLessThan(ALLOWED_MS);
    expect(into(named('src/Big.vb', 'Helper'), 'calls')).toEqual(['calls from Use']);
  });

  it('an Objective-C class whose methods send each other messages', async () => {
    const { text, count } = fill(2.5 * MB, (i) => `- (NSString *)thing${i}:(NSString *)name {\n  NSString *value = [self helper:name];\n  return [self thing${i ? i - 1 : 0}:value];\n}\n\n`,
      '#import <Foundation/Foundation.h>\n\n@interface Big : NSObject\n- (NSString *)helper:(NSString *)x;\n@end\n\n@implementation Big\n- (NSString *)helper:(NSString *)x { return x; }\n\n', '@end\n');
    expect(await index({ 'src/Big.m': text })).toBeLessThan(ALLOWED_MS);
    expect(inFile('src/Big.m', 'method').length).toBeGreaterThanOrEqual(count);
    expect(into(named('src/Big.m', 'thing5:'), 'calls')).toEqual(['calls from thing6:']);
  });

  it('a Vue component of many options-API methods: each call from the method it is in', async () => {
    const { text, count } = fill(2 * MB, (i) => `    thing${i}(name) {\n      const value = this.helper(name);\n      return this.thing${i ? i - 1 : 0}(value);\n    },\n`,
      '<script>\nexport default {\n  name: "Big",\n  methods: {\n    helper(x) { return x; },\n', '  },\n};\n</script>\n\n<template>\n  <div></div>\n</template>\n');
    expect(await index({ 'src/Big.vue': text })).toBeLessThan(ALLOWED_MS);
    expect(inFile('src/Big.vue', 'method')).toHaveLength(count + 1);
    expect(into(named('src/Big.vue', 'thing5'), 'calls')).toEqual(['calls from thing6']);
    expect(into(named('src/Big.vue', `thing${count - 2}`), 'calls')).toEqual([`calls from thing${count - 1}`]);
  });

  it('a file of event listeners: each emit to the listener of its event', async () => {
    const { text, count } = fill(2 * MB, (i) => `function on${i}(x) { return x; }\nemitter.on('e${i}', on${i});\nfunction fire${i}() { emitter.emit('e${i}', ${i}); }\n`,
      "const { EventEmitter } = require('events');\nconst emitter = new EventEmitter();\n\n");
    expect(await index({ 'package.json': '{"name":"big"}\n', 'src/events.js': text })).toBeLessThan(ALLOWED_MS);
    expect(inFile('src/events.js', 'function')).toHaveLength(count * 2);
    expect(into(named('src/events.js', 'on5'), 'calls')).toEqual(['calls from fire5']);
    expect(into(named('src/events.js', `on${count - 1}`), 'calls')).toEqual([`calls from fire${count - 1}`]);
  });

  it('a script minified to one line, full of event listeners (#3501)', async () => {
    // A bundler's output: every function of the file is around every call on its
    // one line. Handlers as minified code passes them: an inline function with
    // no name, a short name used again and again, a method of `this`, a name
    // nothing declares; and one event emitted and listened to from every
    // function. A 0.05 MB file of this took 65 seconds, and the 0.4 MB echarts
    // build of the report 37 with three such registrations in it.
    const file = 'static/lib/bundle.min.js';
    const { text, count } = fill(2 * MB, (i) => `function f${i}(t,e){var n=this;t.on("click",function(t){return e(t)});t.on("move",u);t.on("up",this._end,this);t.on("log",console.log);t.on("change",u);n.emit("change",e)}`,
      'function u(t){return t}', '\n');
    expect(await index({ 'package.json': '{"name":"big"}\n', [file]: text })).toBeLessThan(ALLOWED_MS);
    expect(text.split('\n').filter(Boolean)).toHaveLength(1);
    expect(inFile(file, 'function').filter((n) => /^f\d+$/.test(n.name))).toHaveLength(count);
    // What the pass decides is what it decided: `u` is the handler of "change",
    // linked once from the function the line is read as being in.
    const linked = into(named(file, 'u', 'function'), 'calls');
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatch(/^calls from f\d+$/);
  });
});
