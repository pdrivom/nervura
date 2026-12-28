/**
 * Which questions `nervura_explore` answers with a map of the project. Taking a
 * question about specific code for a broad one is the mistake that matters, so
 * there are far more questions here that must not get the map.
 */
import { describe, expect, it } from 'vitest';
import { isBroadQuestion } from '../src/search/broad-question';

const ask = (query: string, defined: string[] = [], folderName = 'shop') =>
  isBroadQuestion(query, { folderName, defines: (name) => defined.includes(name) });

const BROAD = `
project architecture overview
architecture overview
Architecture overview
Project Architecture Overview
high-level architecture
high level architecture of this project
overall architecture
system architecture
software architecture
what is the architecture
what is the architecture of this codebase?
explain the architecture
explain the architecture of this project
describe the architecture of the codebase
show me the architecture
codebase overview
code overview
repo overview
repository overview
project overview
give me an overview
give me an overview of the project
give me a quick overview of this codebase, please
overview of the codebase
overview of the main modules
high-level overview of the repository
how is this organised
how is this organized?
how is this project organised
how is the code organized
how is the codebase organized
how is this repo structured
how is the project structured?
how is this project laid out
where do I start
where do I start?
Where should I start reading?
where to start
where do we begin
where should I begin reading this code
where does this project start
map of the main modules and entry points
main modules and entry points
main modules
main folders
key components and entry points
what are the main components of this project
what are the main parts of the codebase
what are the main packages
entry points
entry point
entrypoints
what are the entry points
main entry points of the application
where are the entry points of this project
project structure
folder structure
directory structure
directory layout
code structure
codebase structure
repo layout
repository structure and main modules
explain the structure of this repo
explain the project structure
what is the structure of this project
which modules are in this project
what folders does this repo have
codebase map
code map
project map
map of the codebase
map of this repository
how does this codebase work
how does this project work
how does this app work
how does the code work overall
what does this project do
what does this codebase do?
what is this project
what is this repo about
architecture, main modules, entry points
architecture: main modules and entry points
overall structure of the codebase and how the modules connect
how do the main modules fit together
`.trim().split('\n');

const FEATURES = ['auth', 'login', 'cache', 'payment', 'database', 'router', 'plugin', 'search', 'billing', 'queue', 'test', 'build', 'frontend', 'api'];
const ABOUT = [
  (f: string) => `${f} architecture`,
  (f: string) => `${f} overview`,
  (f: string) => `how is the ${f} organised`,
  (f: string) => `where does the ${f} start`,
  (f: string) => `structure of the ${f} modules in this project`,
  (f: string) => `how does the ${f} work in this codebase`,
  (f: string) => `main ${f} entry points`,
  (f: string) => `overview of the project ${f}`,
];

const SPECIFIC = `
how does it work
how does this work
layout structure
app layout
app component
app module
start
start project
start app
project
code
map
map code
modules
module
main
main module
main component
main function
layout
structure
components
summary
project summary page
project list
list projects
show project
show the organization
list organizations
organization
create project
delete the repository
repository pattern
find by id
where is main
where is start
where does it start
where is the code that starts it
what does main do
what does this do
what is this
how do I run this
how do I build this project
how do I install this
who calls start
what calls main
main callers
data structures
data structure overview
component tree
module resolution
module loader
module dependencies of the parser
package manager
directory traversal
folder watcher
file layout on disk
entry point for payments
entry points of the parser
architecture of the resolver
map of users to orders
map function
map reduce
code map lookup
buildEntryPoints modules
ProjectOverview
the Overview component
show Overview
how does the Architecture page work
overview of ReferenceResolver
overview of src/mcp
overview of src
architecture of tools.ts
architecture of App.run
parse_args overview
overview of Foo::bar
overview of render()
what does this project do when a request fails
how does this project handle errors
how does this codebase parse files
where do I start a transaction
where do I start the server
where should I add a new route
how is the main loop structured
how is state organised
project architecture decision records
architecture tests
overview page
dashboard overview
overview tab layout
project settings
project structure validator
arquitetura do projeto
visão geral do projeto
项目架构
プロジェクトの構造
architecture 架构
`.trim().split('\n').concat('', '   ', '?');

describe('isBroadQuestion', () => {
  it('has enough phrasings on both sides to mean something', () => {
    expect(new Set(BROAD).size).toBeGreaterThanOrEqual(60);
    expect(new Set([...SPECIFIC, ...FEATURES.flatMap((f) => ABOUT.map((q) => q(f)))]).size).toBeGreaterThanOrEqual(150);
  });
  it.each(BROAD)('broad: %s', (query) => { expect(ask(query)).toBe(true); });
  it.each(SPECIFIC)('specific: %s', (query) => { expect(ask(query)).toBe(false); });
  it.each(FEATURES)('specific: questions about %s', (feature) => {
    expect(ABOUT.map((q) => q(feature)).filter((q) => ask(q))).toEqual([]);
  });

  it('leaves a question alone when its words are the name of a definition', () => {
    expect(ask('project overview', ['ProjectOverview'])).toBe(false);
    expect(ask('show project overview', ['project_overview'])).toBe(false);
    expect(ask('code map', ['codeMap'])).toBe(false);
    expect(ask('architecture', ['architecture'])).toBe(false);
    expect(ask('architecture')).toBe(true);
    expect(ask('map of the main modules and entry points', ['entry_points'])).toBe(true);
  });

  it('leaves a question alone when a word that only asks is a name here', () => {
    for (const query of ['overview of main', 'main architecture', 'main overview', 'overview of the main']) {
      expect(ask(query, ['main'])).toBe(false);
    }
    expect(ask('list architecture', ['list'])).toBe(false);
    expect(ask('main architecture')).toBe(true);
    expect(ask('list the main modules', ['list', 'main'])).toBe(true);
    expect(ask('explain the architecture', ['explain'])).toBe(true);
    expect(ask('show me the project overview', ['show'])).toBe(true);
  });

  it("takes the project's folder name for the project, unless the index defines it", () => {
    expect(ask('redis architecture', [], 'redis')).toBe(true);
    expect(ask('how is Redis organised', [], 'redis')).toBe(true);
    expect(ask('redis architecture', ['redis'], 'redis')).toBe(false);
    expect(ask('redis architecture', [], 'shop')).toBe(false);
    expect(ask('where does redis start', [], 'redis')).toBe(false);
  });
});

// Written by agents in the benchmark (docs/benchmarks/code-map.md) when told to ask for an overview.
describe('a question that opens by asking for a project overview', () => {
  it.each([
    'project overview: main entry point, crates, and architecture',
    'project overview: architecture, main entry point, main crates',
    'project overview: architecture, main entry points, core modules',
    'project overview: main entry points and architecture layers',
    'project overview: main application entry point, controllers, entities, repositories',
    'project architecture overview: main entry point, controllers, repositories, models',
    'overview of the project: main services and routes',
  ])('may list ordinary kinds of parts: %s', (query) => {
    expect(ask(query)).toBe(true);
  });

  it('may use the name of the project, even one the index defines', () => {
    expect(ask('project overview: main packages, entry points, and architecture of django', ['django'], 'django')).toBe(true);
    expect(ask('project overview: main entry point, crates, and how ripgrep is organised', ['ripgrep'], 'ripgrep')).toBe(true);
  });

  it.each([
    'overview of the project: Engine, Context, RouterGroup, main entry points',
    'project overview: main entry points, Engine, Context, RouterGroup, how requests flow',
    'project overview: main entry points and architecture layers (src/vs/base, platform, editor)',
    'project overview: main entry points, architecture layers, workbench, extensions',
    'project overview: authentication',
    'project overview: gin.go',
    'project overview crates HiArgs',
  ])('keeps its usual answer when it names code or a feature: %s', (query) => {
    expect(ask(query)).toBe(false);
  });

  it.each(['controllers overview', 'models architecture', 'overview of the controllers', 'architecture of the services', 'core architecture',
    'layers', 'routes overview', 'overview of the project controllers'])('needs that opening for those words: %s', (query) => {
    expect(ask(query)).toBe(false);
  });
});
