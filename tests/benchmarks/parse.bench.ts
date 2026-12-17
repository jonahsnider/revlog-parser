import { describe, test } from 'vite-plus/test';
import { indexRevlog, parseRevlog } from '../../src/index.ts';
import { v1 } from '../fixtures.ts';

const bytes = v1(30_000);
describe('30,000 SPARK status frames', { concurrent: false, timeout: 180_000 }, () => {
	test('parseRevlog', async ({ bench }) => {
		await bench('parseRevlog', () => {
			for (const _record of parseRevlog(bytes)) {
				// Discard samples to measure decoding without retaining the log.
			}
		}).run();
	});
	test('indexRevlog', async ({ bench }) => {
		await bench('indexRevlog', () => indexRevlog(bytes)).run();
	});
	test('index and read all columns', async ({ bench }) => {
		await bench('index and read all columns', () => indexRevlog(bytes).columns.map((c) => c.read())).run();
	});
});
