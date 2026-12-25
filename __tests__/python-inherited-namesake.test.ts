/**
 * An inherited method called on a Python class the file imports is looked up in
 * that class's own parents, in Python's method order, not in the parents of
 * every class of the same name. In Django 483 tests of form fields linked to the
 * database `Field.clean`, and `user.save()` to `Model.save`, past the `save` its
 * first parent declares.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeGraph } from '../src';

const KINDS = ['Char', 'Date', 'File', 'Float', 'Slug', 'Time'];
const FILES: Record<string, string> = {
  'db/__init__.py': 'from db.base import Model\n',
  'db/base.py': 'class Model:\n    def save(self):\n        pass\n',
  'db/fields.py': `class Field:\n    def clean(self):\n        pass\n${KINDS.map((k) => `\n\nclass ${k}Field(Field):\n    pass\n`).join('')}`,
  'forms/__init__.py': 'from forms.fields import *\n',
  'forms/fields.py': `class Field:\n    def clean(self):\n        pass\n${KINDS.map((k) => `\n\nclass ${k}Field(Field):\n    pass\n`).join('')}`,
  // The parent through a package that re-exports it, and a namesake `User` with other parents.
  'auth.py': `import db\n\n\nclass Account(db.Model):\n    def save(self):\n        pass\n\n\nclass Permissions(db.Model):\n    pass\n\n\nclass User(Account, Permissions):\n    pass\n`,
  'shop.py': 'import db\n\n\nclass User(db.Model):\n    pass\n',
  // Method order: a first parent's own parent comes before the second parent, unless both share it.
  'order.py': `class Root:
    def save(self):
        pass


class Mixin(Root):
    pass


class Other:
    def save(self):
        pass


class Deep(Mixin, Other):
    pass


class Override(Root):
    def save(self):
        pass


class Diamond(Mixin, Override):
    pass


def deep():
    a = Deep()
    a.save()


def diamond():
    b = Diamond()
    b.save()
`,
  // `db` is a parameter at line 6 of this file, and use_skew.py calls from its own line 6.
  'skew.py': `import db
import order
class Skew(db.Model, order.Other):
    pass
def login(db):
    return db
`,
  'use_skew.py': 'from skew import Skew\n\n\ndef skewed():\n    s = Skew()\n    s.save()\n',
  // `shared` is mail's Client, whatever Client this file imports.
  'web.py': 'class Base:\n    def send(self):\n        pass\n\n\nclass Client(Base):\n    pass\n',
  'mail.py': 'class Transport:\n    def send(self):\n        pass\n\n\nclass Client(Transport):\n    pass\n\n\nshared = Client()\n',
  'use_shared.py': 'from web import Client\nfrom mail import shared\n\n\ndef send_shared():\n    shared.send()\n',
  // The call on `self` reads Child's lineage before the others need its parents.
  'first.py': `class Parent:
    def work(self):
        pass


class Child(Parent):
    def begin(self):
        self.work()

    def hand_over(self):
        return run(self.work)
`,
  'use_first.py': 'from first import Child\n\n\ndef late():\n    c = Child()\n    c.work()\n',
  // Python runs Mix.work here: Sub lists Mix after Base, and Base lists it before Late.
  'relist.py': `class Mix:
    def work(self):
        pass


class Late:
    def work(self):
        pass


class Both(Mix, Late):
    pass


class Sub(Both, Mix):
    pass


def relisted():
    s = Sub()
    s.work()
`,
  'shadow.py': 'from web import Client\n\n\nclass Client(Client):\n    def send(self):\n        pass\n\n\ndef shadowed():\n    c = Client()\n    c.send()\n',
  // More bases than a call can take as arguments.
  'huge.py': `class A:\n    pass\n\n\nclass Huge(${'A,'.repeat(150_000)}):\n    pass\n\n\ndef huge():\n    h = Huge()\n    h.save()\n`,
  'use_forms.py': `from forms.fields import ${KINDS.map((k) => `${k}Field`).join(', ')}\n${KINDS.map((k) => `\n\ndef form_${k}():\n    f = ${k}Field()\n    f.clean()\n`).join('')}`,
  'use_db.py': `from db.fields import ${KINDS.map((k) => `${k}Field`).join(', ')}\n${KINDS.map((k) => `\n\ndef db_${k}():\n    f = ${k}Field()\n    f.clean()\n`).join('')}`,
  'use_auth.py': 'from auth import User\n\n\ndef auth_user():\n    user = User()\n    user.save()\n',
  'use_shop.py': 'from shop import User\n\n\ndef shop_user():\n    user = User()\n    user.save()\n',
};

let root = '';
let cg: CodeGraph;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-py-inherited-namesake-'));
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  cg = await CodeGraph.init(root);
  await cg.indexAll();
});

afterAll(() => {
  cg?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const called = (fn: string, method: string): string[] => {
  const caller = cg.searchNodes(fn).map((r) => r.node).find((n) => n.name === fn)!;
  return cg.getCallees(caller.id).map((c) => c.node).filter((n) => n.name === method).map((n) => `${n.filePath} ${n.qualifiedName}`);
};

describe('an inherited Python method on a class whose name others share', () => {
  it.each(KINDS)('%sField.clean is the one the imported class inherits', (k) => {
    expect(called(`form_${k}`, 'clean')).toEqual(['forms/fields.py Field::clean']);
    expect(called(`db_${k}`, 'clean')).toEqual(['db/fields.py Field::clean']);
  });

  it("follows Python's method order through a deep parent and a diamond", () => {
    expect(called('deep', 'save')).toEqual(['order.py Root::save']);
    expect(called('diamond', 'save')).toEqual(['order.py Override::save']);
  });

  it("reads a class's parents from the class's own line, not the caller's", () => {
    expect(called('skewed', 'save')).toEqual(['db/base.py Model::save']);
  });

  it('does not take an imported value for the class of that name this file imports', () => {
    expect(called('send_shared', 'send').filter((x) => x.startsWith('web.py'))).toEqual([]);
  });

  it('keeps the parents of a class whose own code asked for them first', () => {
    expect(called('hand_over', 'work')).toEqual(['first.py Parent::work']);
    expect(called('late', 'work')).toEqual(['first.py Parent::work']);
  });

  it('follows the order in which a parent lists its own parents', () => {
    expect(called('relisted', 'work')).toEqual(['relist.py Mix::work']);
  });

  it('keeps a call on a class that reuses the name it imports on that class', () => {
    expect(called('shadowed', 'send')).toEqual(['shadow.py Client::send']);
  });

  it('indexes a class with a very long parent list', () => {
    expect(cg.searchNodes('Huge').some((r) => r.node.name === 'Huge')).toBe(true);
  });

  it('follows the imported class, its first parent before its second, and a re-exported parent', () => {
    expect(called('auth_user', 'save')).toEqual(['auth.py Account::save']);
    expect(called('shop_user', 'save')).toEqual(['db/base.py Model::save']);
  });

  // Last: it edits the project.
  it('moves a call in another file when a parent of its class changes parents', async () => {
    fs.writeFileSync(path.join(root, 'first.py'), FILES['first.py']!.replace('class Child(Parent)', 'class Step(Parent):\n    def work(self):\n        pass\n\n\nclass Child(Step)'));
    await cg.sync();
    expect(called('late', 'work')).toEqual(['first.py Step::work']);
  });

  it('links the call again when that class is broken for one sync and then put back', async () => {
    const good = fs.readFileSync(path.join(root, 'first.py'), 'utf8');
    fs.writeFileSync(path.join(root, 'first.py'), good.replace('class Child(Step)', 'class Child'));
    await cg.sync();
    expect(called('late', 'work')).not.toEqual(['first.py Step::work']);
    fs.writeFileSync(path.join(root, 'first.py'), good);
    await cg.sync();
    expect(called('late', 'work')).toEqual(['first.py Step::work']);
  });

  it('works out the order of parents that many classes share once', async () => {
    const shared = Array.from({ length: 60 }, (_, i) => `class S${i}(${Array.from({ length: i }, (_, j) => `S${i - 1 - j}`).join(', ')}):\n    def m${i}(self):\n        pass\n`);
    const below = Array.from({ length: 800 }, (_, i) => `class B${i}(S59):\n    pass\n\ndef use${i}():\n    b = B${i}()\n    b.m0()\n`);
    fs.writeFileSync(path.join(root, 'dense.py'), [...shared, ...below].join('\n'));
    await cg.sync();
    expect(called('use799', 'm0')).toEqual(['dense.py S0::m0']);
  }, 15_000); // 40 s when each class works it out anew
});
