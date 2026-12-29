'use strict';

module.exports = async function* report(events) {
  const results = new Map();
  for await (const { type, data } of events) {
    if (!['test:pass', 'test:fail'].includes(type) || !data.file?.endsWith('.test.js')) continue;
    const failures = results.get(data.file) ?? [];
    if (type === 'test:fail') failures.push(data.name);
    results.set(data.file, failures);
  }
  yield JSON.stringify([...results]);
};
