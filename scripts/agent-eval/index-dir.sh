# Sourced: where the index of a project is, which is outside the project.
export NERVURA_DIRECTORY_JS="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/dist/directory.js"
index_dir() { node -p 'require(process.env.NERVURA_DIRECTORY_JS).getCodeGraphDir(process.argv[1])' "$1"; }
