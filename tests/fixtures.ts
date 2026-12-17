export const u32 = (n: number) => [n, n >>> 8, n >>> 16, n >>> 24].map((x) => x & 255);
const time = [...u32(1_000_000), 1, 0, 0, 0];
const spark = 0x205b803;

export function record(id: number, body: number[]) {
	return Buffer.from([4, id, body.length, body.length >>> 8, ...body]);
}
export const header = record(3, [...Buffer.from('REVLOG'), 2, 0, ...time]);

export function v1(count: number) {
	const log = Buffer.alloc(count * 19);
	for (let i = 0; i < count; i++) {
		const start = i * 19;
		log[start + 1] = 2;
		log[start + 2] = 16;
		log.writeUInt32LE(i * 10, start + 3);
		log.writeUInt32LE(spark + ((i % 3) << 6), start + 7);
		log.writeInt16LE(((i * 131) % 65536) - 32768, start + 11);
		log[start + 17] = i;
	}
	return log;
}

export function v2() {
	const frames: number[] = [];
	for (const [id, count] of [
		[0x205, 10],
		[0xc05, 5],
		[0x705, 5],
		[0x203, 4],
	] as const) {
		for (let i = 0; i < count; i++) {
			frames.push(i, 1, ...u32(id * 65536 + 0xb803 + i * 64), 8, 0x10, 0x27, 0xc8, 0x40, 0x96, 0x11, 0x2c, 0x41);
		}
	}
	const state = record(7, [...time, 0, 0, 0, 0, 0, 0, 0, 5]);
	const loss = record(10, [...time, 1, 1, ...u32(5)]);
	return Buffer.concat([
		header,
		record(4, [1, 3, ...Buffer.from('rio')]),
		record(5, [1, ...u32(0x2052603), 4, 26, 1, 0, 4]),
		record(6, [...time, 1, ...frames]),
		record(6, [...time, 2, 10, 0, ...u32(spark), 2, 255, 255]),
		state,
		state,
		record(8, [...time, 2, 18, 0, 0, 4, ...Buffer.from('CAPH')]),
		record(9, [...time, 2, 3, ...Buffer.from('USB')]),
		loss,
		loss,
	]);
}
