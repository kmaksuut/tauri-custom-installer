#!/usr/bin/env node
const { createProgram } = require('../dist/index.js');
createProgram().parse(process.argv);
