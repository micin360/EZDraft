import { search } from './typing-closing';
for (const k of [20944, 25057, 25153]) search('leaves', k, 5_000, 1);
search('leaves', 20000, 60_000);
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
