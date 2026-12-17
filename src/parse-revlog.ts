import type { FrameIndex } from './frame-index.ts';
import { devices } from './layouts.ts';
import { readField, type Field } from './revlog-can.ts';

const text = new TextDecoder();
const events = [undefined, 'started', 'capturing', 'stopped', 'resumed', 'usb-removed', 'directory-changed'];
const modes = ['unknown', 'autonomous', 'teleoperated', 'utility'];

export type RevlogValue = number | boolean | string;
/** A decoded signal sample in file order. */
export type RevlogRecord = {
	kind: 'sample';
	name: string;
	type: string;
	unit: string | undefined;
	/** Time in microseconds. */
	timestamp: number;
	payload: RevlogValue;
};
export type RevlogGenerator = Generator<RevlogRecord, void, unknown> & {
	/** Byte offset after the last complete record. Excludes an incomplete tail. */
	readonly bytesRead: number;
};

/** Decode a REVLib StatusLogger file in version 1 or 2. */
export function parseRevlog(input: Uint8Array | ArrayBuffer): RevlogGenerator {
	const progress = { bytesRead: 0 };
	const records = decode(input instanceof Uint8Array ? input : new Uint8Array(input), progress);
	return Object.defineProperty(records, 'bytesRead', { get: () => progress.bytesRead }) as RevlogGenerator;
}

function sample(name: string, timestamp: number, payload: RevlogValue): RevlogRecord {
	return {
		kind: 'sample',
		name,
		type: typeof payload === 'number' ? 'int64' : typeof payload,
		unit: undefined,
		timestamp,
		payload,
	};
}

function firmware(model: string, data: Uint8Array) {
	if (model === 'ServoHub' || model === 'Encoder') {
		const i = model === 'Encoder' ? 3 : 0;
		if (data.length < i + 3) return '0.0.0';
		return `${data[i + 2]}.${data[i + 1]}.${data[i]}`;
	}
	if (data.length < 4) return '0.0.0';
	return `${data[0]}.${data[1]}.${data[2]! * 256 + data[3]!}`;
}

type Channel = { fields: Field[]; names: string[]; append: ReturnType<FrameIndex['frame']> | undefined };

export function* decode(
	bytes: Uint8Array,
	progress: { bytesRead: number; onProgress?: (end: number) => void },
	index?: FrameIndex,
): Generator<RevlogRecord, void, unknown> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const buses = new Map<number, string>();
	const dropped = new Map<number, number>();
	const channels = new Map<number, Channel>();
	const previous = new Map<string, RevlogValue>();
	let v2 = false;
	let lastTime = 0;
	let nextProgress = 0;
	const busName = (bus: number) => buses.get(bus) ?? `CAN_${bus}`;
	const path = (bus: number, id: number, model: string) => `/REV/${v2 ? `${busName(bus)}/` : ''}${model}-${id & 63}`;
	// The top three bits are CAN flags, outside the 29-bit identifier.
	const canId = (at: number) => view.getUint32(at, true) & 0x1fffffff;
	const time = (at: number) => view.getUint32(at, true) + view.getUint32(at + 4, true) * 0x100000000;
	function uint(at: number, length: number) {
		let value = 0;
		for (let i = length - 1; i >= 0; i--) value = value * 256 + bytes[at + i]!;
		return value;
	}
	function* change(name: string, timestamp: number, value: RevlogValue) {
		if (previous.get(name) === value) return;
		previous.set(name, value);
		yield sample(name, timestamp, value);
	}
	function* version(bus: number, id: number, data: Uint8Array) {
		const device = devices[id >>> 16];
		if (!device) return;
		const value = firmware(device.name, data);
		yield* change(path(bus, id, device.name) + '/FIRMWARE', v2 ? lastTime : 0, value);
	}

	// REVLOG uses the low four bits of the record header for the ID and size widths.
	while (progress.bytesRead < bytes.length) {
		let pos = progress.bytesRead;
		const flags = bytes[pos++]!;
		const idSize = (flags & 3) + 1;
		const sizeSize = ((flags >>> 2) & 3) + 1;
		if (pos + idSize + sizeSize > bytes.length) break;
		const kind = uint(pos, idSize);
		pos += idSize;
		const size = uint(pos, sizeSize);
		pos += sizeSize;
		const end = pos + size;
		if (end > bytes.length) break;
		if (!progress.bytesRead) v2 = kind === 3;
		if (v2 && kind === 3) {
			if (size < 8 || text.decode(bytes.subarray(pos, pos + 6)) !== 'REVLOG') throw new Error('Invalid REVLOG header.');
			if (bytes[pos + 6] !== 2) throw new Error(`Unsupported REVLOG version ${bytes[pos + 6]}.${bytes[pos + 7]}.`);
			if (size >= 16) lastTime = time(pos + 8);
		}
		progress.bytesRead = end;
		if (progress.onProgress && end >= nextProgress) {
			nextProgress = end + bytes.length / 100;
			progress.onProgress(end);
		}
		if (v2 ? kind === 6 : kind === 2) {
			if (v2 && size < 9) continue;
			const base = v2 ? time(pos) : 0;
			const bus = v2 ? bytes[pos + 8]! : 0;
			if (v2) pos += 9;
			while (pos + (v2 ? 7 : 16) <= end) {
				const timestamp = v2 ? base + view.getUint16(pos, true) : view.getUint32(pos, true) * 1000;
				const id = canId(pos + (v2 ? 2 : 4));
				const length = v2 ? bytes[pos + 6]! : 8;
				pos += v2 ? 7 : 8;
				const start = pos;
				pos += length;
				if (pos > end) break;
				if (v2) lastTime = Math.max(lastTime, timestamp);
				// The bus and 29-bit CAN ID identify a frame layout and its device.
				const key = bus * 0x20000000 + id;
				let channel = channels.get(key);
				if (!channel) {
					const device = devices[id >>> 16];
					const fields = device?.frames[(id >>> 6) & 15];
					if (!device || !fields) continue;
					const prefix = path(bus, id, device.name);
					const names = fields.map((field) => `${prefix}/${field[0]}`);
					channel = { fields, names, append: index?.frame(fields, names) };
					channels.set(key, channel);
				}
				if (channel.append) {
					channel.append(bytes.subarray(start, start + Math.min(8, length)), timestamp, pos);
					continue;
				}
				// Short frames are zero-extended. Never read a float from the following record.
				let data = bytes,
					frameView = view,
					offset = start;
				if (length < 8) {
					const padded = new Uint8Array(8);
					padded.set(bytes.subarray(start, pos));
					data = padded;
					frameView = new DataView(padded.buffer);
					offset = 0;
				}
				for (let i = 0; i < channel.fields.length; i++) {
					const field = channel.fields[i]!;
					const value = readField(data, frameView, offset, field);
					yield {
						kind: 'sample',
						name: channel.names[i]!,
						type: field[1],
						unit: field[2] || undefined,
						timestamp,
						payload: field[1] === 'boolean' ? Boolean(value) : value,
					};
				}
			}
			continue;
		}
		if (!v2) {
			if (kind === 1)
				for (; pos + 10 <= end; pos += 10) yield* version(0, canId(pos), bytes.subarray(pos + 4, pos + 10));
			continue;
		}
		const string = (at: number) => text.decode(bytes.subarray(at + 1, at + 1 + bytes[at]!));
		switch (kind) {
			case 4:
				while (pos + 2 <= end && pos + 2 + bytes[pos + 1]! <= end) {
					buses.set(bytes[pos]!, string(pos + 1));
					pos += 2 + bytes[pos + 1]!;
				}
				break;
			case 5:
				while (pos + 6 <= end) {
					const next = pos + 6 + bytes[pos + 5]!;
					if (next > end) break;
					yield* version(bytes[pos]!, canId(pos + 1), bytes.subarray(pos + 6, next));
					pos = next;
				}
				break;
			case 7:
				if (size < 16) break;
				lastTime = time(pos);
				yield* change('/DS:controlWord/enabled', lastTime, Boolean(bytes[pos + 15]! & 4));
				yield* change('/DS:controlWord/robotMode', lastTime, modes[bytes[pos + 15]! & 3]!);
				break;
			case 8:
				if (size < 13 || 13 + bytes[pos + 12]! > size) break;
				yield* change('/DS:matchInfo/eventName', time(pos), string(pos + 12));
				yield* change('/DS:matchInfo/matchType', time(pos), bytes[pos + 8]!);
				yield* change('/DS:matchInfo/matchNumber', time(pos), view.getUint16(pos + 9, true));
				break;
			case 9: {
				if (size < 10 || 10 + bytes[pos + 9]! > size) break;
				const code = bytes[pos + 8]!;
				const name = events[code] ?? `event-${code}`;
				const detail = string(pos + 9);
				yield sample('/REV/StatusLogger/Event', time(pos), detail ? `${name}: ${detail}` : name);
				break;
			}
			case 10:
				for (let i = pos + 8; i + 6 <= end; i += 6) {
					if (bytes[i + 1] !== 1) continue;
					const bus = bytes[i]!;
					const total = (dropped.get(bus) ?? 0) + view.getUint32(i + 2, true);
					dropped.set(bus, total);
					yield sample(`/REV/StatusLogger/${busName(bus)}/DroppedFrames`, time(pos), total);
				}
		}
	}
}
