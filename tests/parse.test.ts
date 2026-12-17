import { Writable } from 'node:stream';
import { parseREVLOG } from '@rev-robotics/revlog-converter';
import { expect, test } from 'vite-plus/test';
import { isDataRecord, parseDataLog } from 'wpilog-parser';
import { indexRevlog, parseRevlog } from '../src/index.ts';
import { header, record, u32, v1, v2 } from './fixtures.ts';

async function convert(bytes: Buffer) {
	const chunks: Buffer[] = [];
	await parseREVLOG(
		bytes,
		new Writable({
			write(chunk, _encoding, done) {
				chunks.push(chunk);
				done();
			},
		}),
	);
	const result = [];
	for (const record of parseDataLog(Buffer.concat(chunks))) {
		if (!isDataRecord(record)) continue;
		const { entry, payload, timestamp } = record;
		result.push({
			name: entry.name,
			type: entry.type,
			timestamp,
			payload: typeof payload === 'bigint' ? Number(payload) : payload,
		});
	}
	return result;
}
const versions = record(1, [...u32(0x2052603), 26, 1, 0, 4, 0, 0]);
for (const [name, bytes] of [
	['v1', Buffer.concat([versions, versions, v1(100)])],
	['v2', v2()],
] as const) {
	test(`${name} matches REV's WPILOG export`, async () => {
		const expected = await convert(bytes);
		expect(expected.length).toBeGreaterThan(200);
		expect(
			Array.from(parseRevlog(bytes), ({ name, type, timestamp, payload }) => ({ name, type, timestamp, payload })),
		).toEqual(expected);
	});

	test(`${name} indexed columns preserve sample times, values and file order`, () => {
		const records = parseRevlog(bytes);
		const samples = Array.from(records);
		const progress: number[] = [];
		const index = indexRevlog(bytes, (end) => progress.push(end));
		expect(index.bytesRead).toBe(bytes.length);
		expect(progress.length).toBeGreaterThan(0);
		expect(progress.every((offset, i) => offset <= bytes.length && offset > (progress[i - 1] ?? 0))).toBe(true);
		// Several status frames can contribute to one name, including RESERVED.
		const indexed = index.columns.flatMap(({ name, type, unit, timestamps, ends, read }) => {
			const data = read();
			const values = 'numbers' in data ? data.numbers : data.values;
			return Array.from(timestamps, (timestamp, i) => ({
				kind: 'sample',
				name,
				type,
				unit,
				timestamp,
				end: ends[i],
				payload: values[i],
			}));
		});
		indexed.sort((a, b) => a.end - b.end);
		const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
		expect(indexed.map(({ end: _end, ...sample }) => sample).sort(byName)).toEqual(samples.sort(byName));
	});
}

test('an incomplete tail is excluded at every byte boundary', () => {
	const bytes = v1(2);
	for (let n = 0; n <= bytes.length; n++) {
		const slice = bytes.subarray(0, n);
		const records = parseRevlog(slice);
		expect(records.bytesRead).toBe(0);
		Array.from(records);
		expect(records.bytesRead).toBe(n - (n % 19));
		expect(indexRevlog(slice).bytesRead).toBe(records.bytesRead);
	}
});
test('reads an ArrayBuffer and a view with a nonzero offset', () => {
	const input = Uint8Array.from(v2());
	const view = Uint8Array.of(0, ...input, 0).subarray(1, -1);
	expect([...parseRevlog(input.buffer)]).toEqual([...parseRevlog(view)]);
	const { columns } = indexRevlog(view);
	const voltage = columns.find((c) => c.name === '/REV/rio/Spark-3/VOLTAGE')!;
	expect(voltage.unit).toBe('V');
	expect(voltage.timestamps).toBe(columns.find((c) => c.name === '/REV/rio/Spark-3/CURRENT')!.timestamps);
	expect(voltage.timestamps[0]).toBe(2 ** 32 + 1_000_256);
	view.fill(0);
	expect(voltage.read()).toEqual({ numbers: Float64Array.of(200 * 0.0073260073260073) });
});
test('skips unknown records and rejects unsupported headers', () => {
	const unknown = record(99, [1, 2, 3]);
	const bytes = Buffer.concat([header, unknown, v2().subarray(header.length)]);
	expect([...parseRevlog(bytes)]).toEqual([...parseRevlog(v2())]);
	const invalid = Buffer.from(header);
	invalid[10] = 3;
	expect(() => indexRevlog(invalid)).toThrow('version 3.0');
	invalid[4] = 0;
	expect(() => [...parseRevlog(invalid)]).toThrow('header');
});

test('interleaved frames in one batch retain file order across columns', () => {
	const frames: number[] = [];
	for (const [i, frame] of [3, 4, 3].entries()) {
		frames.push(0, 0, ...u32(0x705b803 + frame * 64), 8, ...u32(i + 1), 0, 0, 0, 0);
	}
	const bytes = Buffer.concat([header, record(6, [0, 0, 0, 0, 0, 0, 0, 0, 1, ...frames])]);
	const { columns } = indexRevlog(bytes);
	const samples = columns
		.filter((c) => c.name.endsWith('/TIMESTAMP'))
		.flatMap((column) => {
			const data = column.read();
			if (!('numbers' in data)) throw new Error('Expected numeric timestamps');
			return Array.from(data.numbers, (value, i) => [column.ends[i]!, value] as const);
		});
	expect(samples.sort((a, b) => a[0] - b[0])).toEqual([
		[bytes.length - 30, 1],
		[bytes.length - 15, 2],
		[bytes.length, 3],
	]);
});

test('ignores unknown leading v1 records and CAN flags', () => {
	const frame = v1(1);
	const flagged = Buffer.from(frame);
	flagged[10]! |= 0x80;
	const bytes = Buffer.concat([record(99, [1]), flagged, frame]);
	expect([...parseRevlog(bytes)]).toEqual([...parseRevlog(frame), ...parseRevlog(frame)]);
	expect(indexRevlog(bytes).columns[0]?.timestamps.length).toBe(2);
});

test('empty firmware data matches the converter even with CAN flags', async () => {
	const bytes = Buffer.concat([header, record(5, [0, ...u32(0x82052603), 0])]);
	const expected = await convert(bytes);
	expect(expected[0]?.payload).toBe('0.0.0');
	expect([...parseRevlog(bytes)]).toMatchObject(expected);
});
