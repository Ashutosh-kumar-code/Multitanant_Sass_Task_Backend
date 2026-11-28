const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

/** OpenAPI 3 spec, served as Swagger UI at /docs and raw JSON at /docs/openapi.json. */
module.exports = YAML.parse(fs.readFileSync(path.join(__dirname, 'openapi.yaml'), 'utf8'));
