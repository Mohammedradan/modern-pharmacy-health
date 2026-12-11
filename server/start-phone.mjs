import { networkInterfaces } from 'node:os';

const local = /\b(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)\b/;
const connections = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
  addresses.filter(a => a.family === 'IPv4' && !a.internal && local.test(a.address)).map(a => ({name, host: a.address})));
const requested = process.argv[2];
const choice = requested
  ? connections.find(a => a.host === requested)
  : connections.find(a => /wi.?fi|wlan|ethernet/i.test(a.name) && !/virtual|vethernet/i.test(a.name)) || connections[0];
if (!choice) {
  console.error('Connect the computer to a private Wi-Fi or Ethernet network and try again.');
  if (connections.length) console.error('Available addresses: ' + connections.map(a => a.host).join(', '));
  process.exit(1);
}
process.env.PHARMACY_HOST = choice.host;
process.env.PHARMACY_PORT ||= '3211';
console.log('Android connection address: http://' + choice.host + ':' + process.env.PHARMACY_PORT);
console.log('Network interface: ' + choice.name + '. Keep this window open.');
console.log('Use this demo only with fictional data on a trusted private network.');
await import('./server.mjs');
