import { search } from './typing-closing';
for (const k of [20944, 25057, 25153]) search('back', k, 5_000, 1);
search('back', 20000, 60_000);
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
