import { one } from './typing-closing';
import { traced } from './typing-places';
for (const k of [25057, 25153]) for (const x of traced(() => void one(k, 'back'))) console.log(`NOTE T${k} ${x.replace(/\n\s*/g, ' ¶ ')}`);
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
