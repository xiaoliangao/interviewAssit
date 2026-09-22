import Foundation

/// 能装下任意 JSON 的值。
///
/// 协议里有些字段在 TS 那边是 `unknown`（比如表单的原始数据），Swift 没有对应的
/// 静态类型。与其在生成器里瞎猜，不如老老实实留一个通用值 —— 它只被原样转发，
/// 外壳并不需要理解那些字段。
public enum JSONValue: Codable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null; return }
        if let v = try? c.decode(Bool.self) { self = .bool(v); return }
        if let v = try? c.decode(Double.self) { self = .number(v); return }
        if let v = try? c.decode(String.self) { self = .string(v); return }
        if let v = try? c.decode([JSONValue].self) { self = .array(v); return }
        if let v = try? c.decode([String: JSONValue].self) { self = .object(v); return }
        throw DecodingError.dataCorruptedError(in: c, debugDescription: "认不出的 JSON 值")
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }

    /// 把任意 Encodable 转成 JSONValue —— 调用参数靠它上路
    public init<T: Encodable>(_ value: T) throws {
        if let opt = value as? OptionalProtocol, opt.isNil { self = .null; return }
        let data = try JSONEncoder().encode(value)
        self = try JSONDecoder().decode(JSONValue.self, from: data)
    }
}

/// 用来识别「值是 nil 的 Optional」。泛型参数是 Optional<T> 时，
/// `value as? OptionalProtocol` 能问出它到底有没有值 —— 否则 nil 会被编码成 `null` 之外的东西
private protocol OptionalProtocol {
    var isNil: Bool { get }
}
extension Optional: OptionalProtocol {
    var isNil: Bool { self == nil }
}
