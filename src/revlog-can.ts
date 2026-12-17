export type Field = readonly [
	name: string,
	type: 'boolean' | 'int64' | 'double' | 'float',
	unit: string,
	byte: number,
	bit: number,
	shift: number,
	signed: boolean,
	factor: number,
	offset: number,
	min: number,
	max: number,
];
export type Device = { name: string; frames: Record<number, Field[]> };

/** Each status field fits in a little-endian word starting at its first byte. */
export function readField(data: Uint8Array, view: DataView, start: number, field: Field): number {
	const i = start + field[3];
	let value: number;
	if (field[1] === 'float') {
		value = view.getFloat32(i, true);
	} else {
		// Reads beyond the last field contribute only bits discarded by the shift.
		const word = data[i]! | (data[i + 1]! << 8) | (data[i + 2]! << 16) | (data[i + 3]! << 24);
		const bits = (word >>> field[4]) << field[5];
		value = (field[6] ? bits >> field[5] : bits >>> field[5]) * field[7] + field[8];
	}
	if (field[9] !== 0 || field[10] !== 0) {
		if (value < field[9]) return field[9];
		if (value > field[10]) return field[10];
	}
	return value;
}
