#!/usr/bin/env node
import { createContext } from './context.mjs';
import { main } from './main.mjs';

process.exitCode = main(process.argv.slice(2), createContext());
