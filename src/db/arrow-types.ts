import { DataType, type Field } from 'apache-arrow';

/** Maps the Arrow type DuckDB-WASM returns back to the DuckDB type name shown to the user. */
export function duckTypeOf(t: DataType): string {
  if (DataType.isInt(t)) {
    const signed = ['TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT'];
    const unsigned = ['UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT'];
    const i = Math.log2(t.bitWidth) - 3;
    return (t.isSigned ? signed : unsigned)[i] ?? 'BIGINT';
  }
  if (DataType.isFloat(t)) return t.precision === 2 ? 'DOUBLE' : 'FLOAT';
  if (DataType.isDecimal(t)) return `DECIMAL(${t.precision},${t.scale})`;
  if (DataType.isUtf8(t) || DataType.isLargeUtf8(t)) return 'VARCHAR';
  if (DataType.isBinary(t) || DataType.isLargeBinary(t) || DataType.isFixedSizeBinary(t)) return 'BLOB';
  if (DataType.isBool(t)) return 'BOOLEAN';
  if (DataType.isDate(t)) return 'DATE';
  if (DataType.isTime(t)) return 'TIME';
  if (DataType.isTimestamp(t)) return t.timezone ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP';
  if (DataType.isInterval(t)) return 'INTERVAL';
  if (DataType.isNull(t)) return 'NULL';
  if (DataType.isDictionary(t)) return duckTypeOf(t.dictionary);
  if (DataType.isList(t)) return `${duckTypeOf(t.children[0].type)}[]`;
  if (DataType.isFixedSizeList(t)) return `${duckTypeOf(t.children[0].type)}[${t.listSize}]`;
  if (DataType.isMap(t)) {
    const [k, v] = (t.children[0].type as DataType).children as Field[];
    return `MAP(${duckTypeOf(k.type)}, ${duckTypeOf(v.type)})`;
  }
  if (DataType.isStruct(t)) return `STRUCT(${t.children.map((f) => `${f.name} ${duckTypeOf(f.type)}`).join(', ')})`;
  return String(t);
}
