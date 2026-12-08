// Fake router that always fails the way agent-world-router.js does: JSON error on stderr, exit 1, no result.
console.error(JSON.stringify({type: 'error', error: 'state file corrupt'}));
process.exit(1);
