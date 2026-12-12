// Compatibility entry point for the Android/LAN development launcher.
if(!process.argv.slice(2).includes('--phone'))process.argv.splice(2,0,'--phone');
await import('./start-platform.mjs');
