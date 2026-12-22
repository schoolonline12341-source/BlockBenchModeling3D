#!/usr/bin/env node
import { runCLI } from '../src/cli/main.js';

runCLI(process.argv.slice(2))
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exit(code);
  })
  .catch((err) => {
    if (err.pluginError) {
      process.stderr.write(JSON.stringify(err.pluginError) + '\n');
    } else if (err.renderError) {
      process.stderr.write(JSON.stringify(err.renderError) + '\n');
    } else if (err.code && err.fix) {
      process.stderr.write(JSON.stringify({ error: err.code, message: err.message, fix: err.fix }) + '\n');
    } else {
      process.stderr.write(`Error: ${err.message || err}\n`);
    }
    process.exit(1);
  });
