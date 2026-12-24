// Adds the sample tools and packs to the store in the data folder. Safe to run again.
import { bootstrap } from '../src/bootstrap.js';
import { addSamples } from '../src/samples.js';

await bootstrap();
const added = await addSamples();
console.log(added ? `${added} samples added.` : 'The samples are already there.');
