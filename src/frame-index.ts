import { decode, type RevlogValue } from './parse-revlog.ts';
import { readField, type Field } from './revlog-can.ts';

export type RevlogValues = { numbers: Float64Array<ArrayBuffer> } | { values: RevlogValue[] };

/** File-order samples. Signals from the same frame share timestamps and end offsets. */
export type RevlogColumn = {
	name: string;
	type: string;
	unit: string | undefined;
	timestamps: Float64Array<ArrayBuffer>;
	/** Byte offset after each frame or metadata record. */
	ends: Float64Array<ArrayBuffer>;
	/** Decode this signal from the packed frames. */
	read: () => RevlogValues;
};
export type RevlogIndex = { columns: RevlogColumn[]; bytesRead: number };

export class FrameIndex {
	readonly columns: RevlogColumn[] = [];
	readonly finish: (() => void)[] = [];
	frame(fields: Field[], names: string[]) {
		let length = 0;
		let data = new Uint8Array(16 * 8);
		let timestamps = new Float64Array(16);
		let ends = new Float64Array(16);
		const group = fields.map((field, i): RevlogColumn => ({
			name: names[i]!,
			type: field[1],
			unit: field[2] || undefined,
			timestamps,
			ends,
			read() {
				const view = new DataView(data.buffer);
				if (field[1] === 'boolean') {
					const values: boolean[] = [];
					for (let j = 0; j < length; j++) values[j] = Boolean(readField(data, view, j * 8, field));
					return { values };
				}
				const numbers = new Float64Array(length);
				for (let j = 0; j < length; j++) numbers[j] = readField(data, view, j * 8, field);
				return { numbers };
			},
		}));
		this.columns.push(...group);
		this.finish.push(() => {
			timestamps = timestamps.slice(0, length);
			ends = ends.slice(0, length);
			for (const column of group) {
				column.timestamps = timestamps;
				column.ends = ends;
			}
		});
		return (payload: Uint8Array, time: number, end: number) => {
			if (length === timestamps.length) {
				const size = length * 2;
				const bytes = new Uint8Array(size * 8);
				bytes.set(data);
				data = bytes;
				const times = new Float64Array(size);
				times.set(timestamps);
				timestamps = times;
				const offsets = new Float64Array(size);
				offsets.set(ends);
				ends = offsets;
			}
			timestamps[length] = time;
			ends[length] = end;
			data.set(payload, length++ * 8);
		};
	}
}

/** Index complete records, leaving CAN signals packed until a column is read. */
export function indexRevlog(input: Uint8Array | ArrayBuffer, onProgress?: (bytesRead: number) => void): RevlogIndex {
	const frames = new FrameIndex();
	const other = new Map<string, { times: number[]; ends: number[]; values: RevlogValue[] }>();
	const progress = { bytesRead: 0, onProgress };
	for (const record of decode(input instanceof Uint8Array ? input : new Uint8Array(input), progress, frames)) {
		const { name, type, unit, timestamp, payload } = record;
		let series = other.get(name);
		if (!series) {
			const times: number[] = [],
				ends: number[] = [],
				values: RevlogValue[] = [];
			series = { times, ends, values };
			other.set(name, series);
			const column: RevlogColumn = {
				name,
				type,
				unit,
				timestamps: new Float64Array(),
				ends: new Float64Array(),
				read: () => (typeof values[0] === 'number' ? { numbers: Float64Array.from(values as number[]) } : { values }),
			};
			frames.columns.push(column);
			frames.finish.push(() => {
				column.timestamps = Float64Array.from(times);
				column.ends = Float64Array.from(ends);
			});
		}
		series.times.push(timestamp);
		series.ends.push(progress.bytesRead);
		series.values.push(payload);
	}
	for (const finish of frames.finish) finish();
	return { columns: frames.columns, bytesRead: progress.bytesRead };
}
