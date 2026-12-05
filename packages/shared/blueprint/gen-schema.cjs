// Writes schema.json from schema.ts (the JSON Schema of cipherline.blueprint/v1) for editors and the MCP's resources.
//   cd packages/shared && node blueprint/gen-schema.cjs      (needs ts-node: it is in apps/api's dev dependencies)
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const { BLUEPRINT_JSON_SCHEMA } = require('./schema.ts');
require('fs').writeFileSync(require('path').join(__dirname, 'schema.json'), JSON.stringify(BLUEPRINT_JSON_SCHEMA, null, 2) + '\n');
console.log('wrote schema.json');
