/**
 * A large file indexes in the time its size asks for: a framework's routes file.
 * See large-file-project.ts for what these cases pin.
 */

import { describe, it, expect } from 'vitest';
import { ALLOWED_MS, MB, each, fill, graph, inFile, index, into, named, startOver } from './large-file-project';

describe('a large file indexes in the time its size asks for: a framework\'s routes file', () => {
  it('an Express file of inline route handlers', async () => {
    const { text, count } = fill(2.5 * MB, (i) => `app.get('/x${i}', (req, res) => {\n  res.json(helper(${i}));\n});\n\n`,
      "const express = require('express');\nconst app = express();\nfunction helper(x) { return x; }\n\n", 'module.exports = app;\n');
    expect(await index({ 'package.json': '{"name":"big","dependencies":{"express":"^4.0.0"}}\n', 'server.js': text })).toBeLessThan(ALLOWED_MS);
    const routes = inFile('server.js', 'route');
    expect(routes).toHaveLength(count);
    expect(routes.filter((r) => r.name.endsWith(' /x5') || r.name === '/x5')).toHaveLength(1);
  });

  it('a routes file and its controller, in CodeIgniter, Rails and Play: each route to its own action', async () => {
    const n = 30_000;
    expect(await index({
      'index.php': "<?php\ndefine('BASEPATH', 'system/');\n",
      'system/core/CodeIgniter.php': '<?php\n',
      'application/controllers/Big.php': `<?php\nclass Big extends CI_Controller {\n${each(n, (i) => `  public function x${i}() { return ${i}; }\n`)}}\n`,
      'application/config/routes.php': `<?php\n$route['default_controller'] = 'big';\n${each(n, (i) => `$route['x${i}'] = 'big/x${i}';\n`)}`,
    })).toBeLessThan(ALLOWED_MS);
    expect(into(named('application/controllers/Big.php', 'x5'), 'references')).toEqual(['references from ANY /big/x5', 'references from ANY /x5']);
    expect(into(named('application/controllers/Big.php', `x${n - 1}`), 'references')).toContain(`references from ANY /x${n - 1}`);
    startOver();

    expect(await index({
      'Gemfile': "source 'https://rubygems.org'\ngem 'rails'\n",
      'config/application.rb': "require 'rails/all'\n",
      'app/controllers/big_controller.rb': `class BigController < ApplicationController\n${each(n, (i) => `  def x${i}\n  end\n\n`)}end\n`,
      'config/routes.rb': `Rails.application.routes.draw do\n${each(n, (i) => `  get '/x${i}', to: 'big#x${i}'\n`)}end\n`,
    })).toBeLessThan(ALLOWED_MS);
    expect(into(named('app/controllers/big_controller.rb', 'x5'), 'references')).toEqual(['references from GET /x5']);
    expect(into(named('app/controllers/big_controller.rb', `x${n - 1}`), 'references')).toEqual([`references from GET /x${n - 1}`]);
    startOver();

    expect(await index({
      'build.sbt': 'lazy val root = (project in file(".")).enablePlugins(PlayScala)\n',
      'app/controllers/Big.scala': `package controllers\n\nimport play.api.mvc._\n\nclass Big extends BaseController {\n${each(n, (i) => `  def x${i} = Action { Ok("${i}") }\n`)}}\n`,
      'conf/routes': each(n, (i) => `GET     /x${i}     controllers.Big.x${i}\n`),
    })).toBeLessThan(ALLOWED_MS);
    expect(into(named('app/controllers/Big.scala', 'x5'), 'references')).toEqual(['references from GET /x5']);
    expect(into(named('app/controllers/Big.scala', `x${n - 1}`), 'references')).toEqual([`references from GET /x${n - 1}`]);
  });

  it('a Spring controller of request mappings', async () => {
    const { text, count } = fill(2.5 * MB, (i) => `  @RequestMapping(value = "/x${i}", method = RequestMethod.POST)\n  public ResponseEntity<String> x${i}(@RequestBody String body) {\n    return ResponseEntity.ok(service.handle(body));\n  }\n\n`,
      'package x;\n\nimport org.springframework.http.ResponseEntity;\nimport org.springframework.web.bind.annotation.*;\n\n@RestController\npublic class BigController {\n  private final BigService service = new BigService();\n\n',
      '}\n\nclass BigService {\n  String handle(String body) { return body; }\n}\n');
    expect(await index({
      'pom.xml': '<project><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>\n',
      'src/main/java/x/BigController.java': text,
    })).toBeLessThan(ALLOWED_MS);
    expect(inFile('src/main/java/x/BigController.java', 'route')).toHaveLength(count);
    expect(into(named('src/main/java/x/BigController.java', 'x5'), 'references')).toEqual(['references from POST /x5']);
    expect(graph().getCallers(named('src/main/java/x/BigController.java', 'handle').id)).toHaveLength(count);
  });

  it('a React Router table: each route to its page, a nested route under its parent\'s path', async () => {
    const n = 18_000;
    const text = `import React from 'react';\nimport { Routes, Route, useNavigate } from 'react-router-dom';\n\n${each(n, (i) => `function Page${i}() { return <div>${i}</div>; }\n`)}\n` +
      `export function Nav() {\n  const navigate = useNavigate();\n${each(500, (i) => `  const go${i} = () => navigate('/x${i}');\n`)}  return null;\n}\n\n` +
      `export function App() {\n  return (\n    <Routes>\n${each(n, (i) => `      <Route path="/x${i}" element={<Page${i} />} />\n`)}` +
      `      <Route path="/shop">\n        <Route path="cart" element={<Page0 />} />\n      </Route>\n    </Routes>\n  );\n}\n`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(1.5 * MB);
    expect(await index({ 'package.json': '{"name":"big","dependencies":{"react":"^18.0.0","react-router-dom":"^6.0.0"}}\n', 'src/routes.tsx': text })).toBeLessThan(ALLOWED_MS);
    const routes = inFile('src/routes.tsx', 'route').map((r) => r.name);
    // The parent is a route of its own; its child's path is joined to it.
    expect(routes).toHaveLength(n + 2);
    expect(routes).toContain('/shop');
    expect(routes).toContain('/shop/cart');
    expect(into(named('src/routes.tsx', 'Page5'), 'references')).toEqual(['references from /x5']);
    expect(into(named('src/routes.tsx', '/x5'), 'navigates')).toEqual(['navigates from go5']);
    expect(into(named('src/routes.tsx', `Page${n - 1}`), 'references')).toEqual([`references from /x${n - 1}`]);
  });

  it('an Angular routes file of components', async () => {
    const n = 16_000;
    const text = `import { Component } from '@angular/core';\nimport { Routes } from '@angular/router';\n\n${each(n, (i) => `@Component({ selector: 'p-${i}', template: '' })\nexport class Page${i}Component {}\n`)}\n` +
      `export const routes: Routes = [\n${each(n, (i) => `  { path: 'x${i}', component: Page${i}Component },\n`)}];\n`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(1.5 * MB);
    expect(await index({ 'package.json': '{"name":"big","dependencies":{"@angular/core":"^17.0.0","@angular/router":"^17.0.0"}}\n', 'src/app/app.routes.ts': text })).toBeLessThan(ALLOWED_MS);
    expect(inFile('src/app/app.routes.ts', 'route')).toHaveLength(n);
    expect(into(named('src/app/app.routes.ts', 'Page5Component'), 'references')).toEqual(['references from /x5']);
    expect(into(named('src/app/app.routes.ts', `Page${n - 1}Component`), 'references')).toEqual([`references from /x${n - 1}`]);
  });
});
