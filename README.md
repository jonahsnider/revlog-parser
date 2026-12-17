# revlog-parser

Read REVLib StatusLogger files (`.revlog`) in JavaScript or TypeScript. The ESM package runs in browsers and Node.js and has no runtime dependencies.

## Usage

Pass a `Uint8Array` or an `ArrayBuffer` to `parseRevlog`. For a browser `File`, use `await file.arrayBuffer()`.

```ts
import { parseRevlog } from 'revlog-parser';

function readFile(bytes: ArrayBuffer) {
	const records = parseRevlog(bytes);
	for (const record of records) {
		console.log(record.timestamp, record.name, record.payload, record.unit);
	}
	return bytes.byteLength - records.bytesRead;
}
```

The generator yields samples in file order. Timestamps are in microseconds and can arrive out of order. If the file ends mid-record, `bytesRead` stops at the last complete record.

Both versions support SPARK, Servo Hub, encoder, and A301 signals. Version 1 names signals by device and ID, such as `/REV/Spark-3/VOLTAGE`. Firmware tables in version 1 have no timestamp, so their samples use zero.

Version 2 includes the CAN bus in each path, such as `/REV/CAN_S0/Spark-3/VOLTAGE`. It also records Driver Station state, match information, logger events, and dropped frame counts. The parser skips unknown devices and frame layouts. It rejects unsupported major versions.

## Reading selected signals

Use `indexRevlog` to scan a log once and decode individual CAN signals on demand. The index keeps a packed copy of the frames. Use `parseRevlog` for a single pass with lower memory use.

```ts
import { indexRevlog } from 'revlog-parser';

function readVoltages(bytes: Uint8Array) {
	const index = indexRevlog(bytes);
	for (const column of index.columns) {
		if (!column.name.endsWith('/VOLTAGE')) continue;
		const data = column.read();
		if ('numbers' in data) console.log(column.timestamps, data.numbers);
	}
}
```

Numeric columns return a `Float64Array` in `numbers`. Boolean and string columns return an array in `values`. Signals in a frame share `timestamps` and `ends`. Treat both arrays as read-only. Multiple columns can share a name. Use `ends[i]`, the byte offset after the frame or metadata record containing sample `i`, to merge them in file order.

See the [API report](etc/revlog-parser.api.md) for the exported types.
