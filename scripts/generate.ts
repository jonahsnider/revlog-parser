import { readFileSync, writeFileSync } from 'node:fs';
import { Dbc } from '@rev-robotics/revlog-converter/dist/lib/revDBC.js';
import type { Field } from '../src/revlog-can.ts';

const devices = [
	[0x205, 'Spark', 'spark'],
	[0xc05, 'ServoHub', 'servo_hub'],
	[0x705, 'Encoder', 'encoder'],
	[0x203, 'A301', 'a301'],
] as const;

const output = [
	'// Generated from REV Robotics public DBC files by scripts/generate.ts. See REV-LICENSE.',
	"import type { Device } from './revlog-can.ts';",
	'export const devices: Record<number, Device> = {',
];
for (const [id, name, file] of devices) {
	const url = import.meta.resolve(`@rev-robotics/revlog-converter/dist/resources/${file}.public.dbc`);
	const db = new Dbc().load(readFileSync(new URL(url), 'utf8'));
	output.push(`${id}: {name:'${name}',frames:{`);
	const frames = new Set<number>();
	for (const m of db.messages.values()) {
		if (!/^(STATUS_|PERIODIC_FRAME_)/.test(m.name)) continue;
		const index = (m.id >>> 6) & 15;
		if (frames.has(index)) throw new Error(`Duplicate frame ${name} ${index}`);
		frames.add(index);
		output.push(`${index}: [`);
		for (const s of m.signals.values()) {
			if (
				!s.isLittleEndian ||
				s.startBit + s.length > 64 ||
				s.length + (s.startBit % 8) > 32 ||
				s.dataType === 'double' ||
				(s.dataType === 'float' && (s.startBit % 8 || s.length !== 32))
			)
				throw new Error(`Unsupported layout for ${name} ${s.name}`);
			const folder = s.name.endsWith('FAULT') ? 'FAULT/' : s.name.endsWith('WARNING') ? 'WARNING/' : '';
			const type = s.length === 1 ? 'boolean' : s.dataType === 'float' ? 'float' : s.factor !== 1 ? 'double' : 'int64';
			const field: Field = [
				folder + s.name,
				type,
				s.unit,
				s.startBit >>> 3,
				s.startBit % 8,
				32 - s.length,
				s.isSigned,
				s.factor,
				s.offset,
				s.min,
				s.max,
			];
			output.push(JSON.stringify(field) + ',');
		}
		output.push('],');
	}
	if (!frames.size) throw new Error(`Missing status frames for ${name}`);
	output.push('}},');
}
output.push('};', '');
writeFileSync(new URL('../src/layouts.ts', import.meta.url), output.join('\n'));
