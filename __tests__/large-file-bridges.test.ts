/**
 * A large file indexes in the time its size asks for: calls from one language into another.
 * See large-file-project.ts for what these cases pin.
 */

import { describe, it, expect } from 'vitest';
import { ALLOWED_MS, MB, each, fill, graph, inFile, index, into, named } from './large-file-project';

describe('a large file indexes in the time its size asks for: calls from one language into another', () => {
  it('a React Native Fabric spec of many props: each where its name first stands', async () => {
    const { text, count } = fill(2 * MB, (i) => `  prop${i}?: string;\n  onEvent${i}?: CT.DirectEventHandler<Readonly<{ value: string }>>;\n`,
      "import { codegenNativeComponent } from 'react-native';\nimport type { ViewProps, CodegenTypes as CT } from 'react-native';\n\nexport interface NativeProps extends ViewProps {\n" +
      // Named in a type before it is declared: a prop is placed where its name first occurs.
      '  first?: Wrapper<late>;\n',
      "  late?: string;\n}\n\nexport default codegenNativeComponent<NativeProps>('Big');\n");
    expect(await index({
      'package.json': '{"name":"big","dependencies":{"react-native":"^0.74.0"}}\n',
      'ios/BigView.mm': '#import <React/RCTViewComponentView.h>\n\n@interface BigView : RCTViewComponentView\n@end\n\n@implementation BigView\n@end\n',
      'src/BigNativeComponent.ts': text,
    })).toBeLessThan(ALLOWED_MS);
    const props = graph().getNodesInFile('src/BigNativeComponent.ts').filter((n) => n.id.startsWith('fabric-prop:'));
    expect(props).toHaveLength(count * 2 + 2);
    const lineOf = (name: string): number[] => props.filter((n) => n.name === name).map((n) => n.startLine);
    // Four lines above the interface's first prop; then two lines to each pair.
    for (const k of [0, 1, 10, Math.floor(count / 2), count - 1]) {
      expect(lineOf(`prop${k}`), `prop${k}`).toEqual([6 + 2 * k]);
      expect(lineOf(`onEvent${k}`), `onEvent${k}`).toEqual([7 + 2 * k]);
    }
    expect(lineOf('first')).toEqual([5]);
    expect(lineOf('late')).toEqual([5]);
    expect(inFile('src/BigNativeComponent.ts', 'component').map((n) => n.name)).toEqual(['Big']);
  });

  it('an Objective-C file of messages to a Swift class: each to the `@objc` method it names, and to no other', async () => {
    const n = 14_000;
    // Windows line endings, which the lines above a declaration are read through.
    const swift = `import Foundation\n\n@objc class Big: NSObject {\n${each(n, (i) => `  @objc func thing${i}(name: String) -> String {\n    return name\n  }\n\n`)}` +
      '  func hidden(name: String) -> String {\n    return name\n  }\n\n  @objc\n  func above(name: String) -> String {\n    return name\n  }\n}\n';
    const objc = `#import "Big-Swift.h"\n\n@interface Use : NSObject\n@end\n\n@implementation Use\n- (void)use:(Big *)big {\n${each(n, (i) => `  [big thing${i}WithName:@"x"];\n`)}` +
      '  [big hiddenWithName:@"x"];\n  [big aboveWithName:@"x"];\n}\n@end\n';
    expect(await index({ 'Sources/Big.swift': swift.replace(/\n/g, '\r\n'), 'Sources/Use.m': objc })).toBeLessThan(ALLOWED_MS);
    expect(inFile('Sources/Big.swift', 'method')).toHaveLength(n + 2);
    for (const i of [0, 5, n - 1]) expect(into(named('Sources/Big.swift', `thing${i}`), 'calls'), `thing${i}`).toEqual(['calls from use:']);
    // `@objc` on the line above counts; a method with none is not Objective-C's to call.
    expect(into(named('Sources/Big.swift', 'above'), 'calls')).toEqual(['calls from use:']);
    expect(into(named('Sources/Big.swift', 'hidden'), 'calls')).toEqual([]);
  });

  it('a file of calls on a React Native TurboModule: each to the native method of its name', async () => {
    const n = 14_000;
    expect(await index({
      'package.json': '{"name":"big","dependencies":{"react-native":"^0.74.0"}}\n',
      'src/NativeBig.ts': `import type { TurboModule } from 'react-native';\nimport { TurboModuleRegistry } from 'react-native';\n\nexport interface Spec extends TurboModule {\n${each(n, (i) => `  thing${i}(name: string): string;\n`)}}\n\nexport default TurboModuleRegistry.getEnforcing<Spec>('Big');\n`,
      'ios/Big.mm': `#import "Big.h"\n\n@implementation Big\nRCT_EXPORT_MODULE()\n\n${each(n, (i) => `- (NSString *)thing${i}:(NSString *)name {\n  return name;\n}\n\n`)}@end\n`,
      'src/use.ts': `import Big from './NativeBig';\n\nexport function use() {\n${each(n, (i) => `  Big.thing${i}('x');\n`)}}\n`,
    })).toBeLessThan(ALLOWED_MS);
    for (const i of [0, 5, n - 1]) expect(into(named('ios/Big.mm', `thing${i}:`), 'calls'), `thing${i}:`).toEqual(['calls from use']);
    expect(graph().getCallees(named('src/use.ts', 'use').id).length).toBeGreaterThanOrEqual(n);
  });

  it('a React Native shim that exposes a Swift class of many methods: the shim is read, and each call arrives', async () => {
    // The grammar cannot parse `RCT_EXTERN_METHOD(…)` under `@interface`, and
    // its recovery took the square of these lines inside the parser: at this
    // many the parse ran out its budget and the shim was left with nothing.
    // The parser is given the implementation the macros expand to instead.
    const n = 30_000;
    expect(await index({
      'package.json': '{"name":"big","dependencies":{"react-native":"^0.74.0"}}\n',
      'ios/Big.m': `#import <React/RCTBridgeModule.h>\n\n@interface RCT_EXTERN_MODULE(Big, NSObject)\n${each(n, (i) => `RCT_EXTERN_METHOD(thing${i}:(NSString *)name)\n`)}+ (BOOL)requiresMainQueueSetup { return NO; }\n@end\n`,
      'ios/Big.swift': `import Foundation\n\n@objc(Big)\nclass Big: NSObject {\n${each(n, (i) => `  @objc func thing${i}(_ name: String) {\n  }\n\n`)}}\n`,
      'src/use.js': `import { NativeModules } from 'react-native';\n\nexport function use() {\n${each(n, (i) => `  NativeModules.Big.thing${i}('x');\n`)}}\n`,
    })).toBeLessThan(ALLOWED_MS);
    expect(named('ios/Big.m', 'Big').kind).toBe('class');
    // Three lines above the first macro, then one line to each.
    expect(named('ios/Big.m', 'requiresMainQueueSetup', 'method').startLine).toBe(n + 4);
    for (const i of [0, 5, n - 1]) expect(into(named('ios/Big.swift', `thing${i}`), 'calls'), `thing${i}`).toEqual(['calls from use']);
  });

  it('a Tauri front end of many invokes: each to its command, but not one a local binding hides', async () => {
    const n = 25_000;
    const core = `${each(n, (i) => `#[tauri::command]\nfn cmd${i}(x: i32) -> i32 {\n    x\n}\n\n`)}fn main() {\n    tauri::Builder::default().invoke_handler(tauri::generate_handler![${Array.from({ length: n }, (_, i) => `cmd${i}`).join(', ')}]).run();\n}\n`;
    const front = `import { invoke } from '@tauri-apps/api/core';\n\nexport async function use() {\n${each(n, (i) => `  await invoke('cmd${i}', { x: 1 });\n`)}}\n\n` +
      // Its own \`invoke\`, taken from what it is handed, some thousand lines into a function of other calls.
      `export async function local(api: { invoke: (name: string) => Promise<void> }) {\n${each(3000, (i) => `  await api.invoke('other${i}');\n`)}  const { invoke } = api;\n  await invoke('cmd7');\n}\n\n` +
      'export async function before(api: { invoke: (name: string) => Promise<void> }) {\n  await invoke(\'cmd8\');\n  const { invoke: mine } = api;\n  await mine(\'cmd9\');\n}\n';
    expect(await index({
      'package.json': '{"name":"big","dependencies":{"@tauri-apps/api":"^2.0.0"}}\n',
      'src-tauri/Cargo.toml': '[package]\nname = "big"\nversion = "0.1.0"\n\n[dependencies]\ntauri = "2"\n',
      'src-tauri/src/main.rs': core,
      'src/use.ts': front,
    })).toBeLessThan(ALLOWED_MS);
    expect(into(named('src-tauri/src/main.rs', 'cmd5'), 'calls')).toEqual(['calls from use']);
    expect(into(named('src-tauri/src/main.rs', `cmd${n - 1}`), 'calls')).toEqual(['calls from use']);
    // Hidden by the function's own binding where it is called; not where it is called above the binding.
    expect(into(named('src-tauri/src/main.rs', 'cmd7'), 'calls')).toEqual(['calls from use']);
    expect(into(named('src-tauri/src/main.rs', 'cmd8'), 'calls')).toEqual(['calls from before', 'calls from use']);
  });
});
