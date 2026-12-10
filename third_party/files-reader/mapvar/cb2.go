// Package mapvar — lecture des variantes de carte Halo Infinite (.mvar).
//
// Format : Microsoft Bond CompactBinary v2 (corroboré par InfiniteMITM qui associe
// le content-type alias `:ct-bond` aux réponses `/ugcstorage/map/.../*.mvar`).
//
// cb2.go implémente le lecteur bas niveau générique : varint, zigzag, tags de champ,
// conteneurs, structs longueur-préfixées. Aucune connaissance de la grammaire .mvar
// ici — voir mapvar.go.
//
// Règle de robustesse : tout tag/type inconnu remonte une erreur. On ne saute JAMAIS
// silencieusement un octet : un décalage d'un octet produirait des positions d'objectif
// plausibles mais fausses, ce qui est pire que pas d'objectif du tout.
package mapvar

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
)

// ErrCompteHorsBornes : un compte de conteneur, de map ou de chaine annonce plus d elements que
// les octets restants ne peuvent en porter (lot J2.8, constat RB1-4, 2026-09-26). Le flux est
// tronque ou corrompu : aucune allocation n est tentee.
var ErrCompteHorsBornes = errors.New("cb2: count out of bounds")

// Types Bond (BondDataType).
const (
	btStop     byte = 0
	btStopBase byte = 1
	btBool     byte = 2
	btUint8    byte = 3
	btUint16   byte = 4
	btUint32   byte = 5
	btUint64   byte = 6
	btFloat    byte = 7
	btDouble   byte = 8
	btString   byte = 9
	btStruct   byte = 10
	btList     byte = 11
	btSet      byte = 12
	btMap      byte = 13
	btInt8     byte = 14
	btInt16    byte = 15
	btInt32    byte = 16
	btInt64    byte = 17
	btWString  byte = 18
)

// Value est un nœud générique de l'arbre Bond décodé.
type Value struct {
	Type   byte
	Int    int64            // entiers signés
	Uint   uint64           // entiers non signés + bool
	Float  float64          // float/double
	Str    string           // string/wstring
	Fields map[uint16]Value // struct
	Items  []Value          // list/set
	Pairs  []KeyValue       // map
}

// KeyValue est une entrée de conteneur BT_MAP.
type KeyValue struct {
	Key Value
	Val Value
}

// Field retourne le champ d'id donné et un booléen de présence.
func (v Value) Field(id uint16) (Value, bool) {
	if v.Fields == nil {
		return Value{}, false
	}
	f, ok := v.Fields[id]
	return f, ok
}

type decoder struct {
	buf []byte
	pos int
	// depth is the number of values being read inside one another (a struct in a struct, a list
	// of lists); maxDepth is the limit readValue and readStruct refuse to pass.
	depth    int
	maxDepth int
}

// MaxDepth is the deepest nesting of values a document may have. Each level of a struct in a
// struct costs two bytes, so a 4 MB file reaches a million levels and the recursion overflows
// the Go stack, a fatal error no recover can catch; a real variant stays within a few levels.
// Measured 2026-12-10 on the two map.mvar files (1.1 and 1.2 MB) of the matches available read-only:
// the deepest nesting is 15 (the smallest limit under which both still decode; a struct read
// through readValue counts twice, once there and once in readStruct), so 64
// leaves a margin of more than four. A level is one count.
// LOCAL-CHANGE (infinite-theater-3d): added.
const MaxDepth = 64

func (d *decoder) enter() error {
	d.depth++
	if d.depth > d.maxDepth {
		return fmt.Errorf("%w: nesting deeper than %d levels at %d", ErrCompteHorsBornes, d.maxDepth, d.pos)
	}
	return nil
}

func (d *decoder) leave() { d.depth-- }

func (d *decoder) readByte() (byte, error) {
	if d.pos >= len(d.buf) {
		return 0, fmt.Errorf("cb2: end of buffer at %d", d.pos)
	}
	b := d.buf[d.pos]
	d.pos++
	return b, nil
}

func (d *decoder) readBytes(n int) ([]byte, error) {
	if n < 0 || d.pos+n > len(d.buf) {
		return nil, fmt.Errorf("cb2: read of %d bytes out of bounds at %d", n, d.pos)
	}
	out := d.buf[d.pos : d.pos+n]
	d.pos += n
	return out, nil
}

func (d *decoder) readVarint() (uint64, error) {
	var out uint64
	var shift uint
	for {
		b, err := d.readByte()
		if err != nil {
			return 0, err
		}
		out |= uint64(b&0x7F) << shift
		if b&0x80 == 0 {
			return out, nil
		}
		shift += 7
		if shift > 63 {
			return 0, fmt.Errorf("cb2: varint too long at %d", d.pos)
		}
	}
}

func zigzag(u uint64) int64 { return int64(u>>1) ^ -int64(u&1) }

// readTag lit un octet de tag : type = tag&0x1F, field_id = tag>>5 avec
// extension 1 octet (id nibble 6) ou 2 octets little-endian (id nibble 7).
func (d *decoder) readTag() (typ byte, id uint16, err error) {
	tag, err := d.readByte()
	if err != nil {
		return 0, 0, err
	}
	typ = tag & 0x1F
	switch tag >> 5 {
	case 6:
		b, e := d.readByte()
		if e != nil {
			return 0, 0, e
		}
		id = uint16(b)
	case 7:
		raw, e := d.readBytes(2)
		if e != nil {
			return 0, 0, e
		}
		id = binary.LittleEndian.Uint16(raw)
	default:
		id = uint16(tag >> 5)
	}
	return typ, id, nil
}

// readContainerHeader lit l'en-tête d'un BT_LIST/BT_SET.
// Encodage CompactBinary : si count < 7, un octet = ((count+1)<<5)|elemType ;
// sinon un octet = elemType (3 bits hauts nuls) suivi d'un varint count.
func (d *decoder) readContainerHeader() (elemType byte, count int, err error) {
	b, err := d.readByte()
	if err != nil {
		return 0, 0, err
	}
	elemType = b & 0x1F
	if n := b >> 5; n != 0 {
		count, err = d.borneCompte(uint64(n)-1, coutMinimalDe(elemType))
		return elemType, count, err
	}
	c, err := d.readVarint()
	if err != nil {
		return 0, 0, err
	}
	count, err = d.borneCompte(c, coutMinimalDe(elemType))
	return elemType, count, err
}

// borneCompte refuse un compte de `c` elements quand les octets restants ne peuvent pas les
// porter, chacun en consommant au moins `coutMinimal` : le compte est alors faux par
// construction, et l allouer ferait tomber le processus.
func (d *decoder) borneCompte(c uint64, coutMinimal int) (int, error) {
	reste := len(d.buf) - d.pos
	if c > uint64(reste/coutMinimal) {
		return 0, fmt.Errorf("%w: %d element(s) of at least %d byte(s) at %d, %d byte(s) remaining",
			ErrCompteHorsBornes, c, coutMinimal, d.pos, reste)
	}
	return int(c), nil
}

// coutMinimalDe rend le nombre d octets qu une valeur du type `typ` consomme AU MINIMUM : un
// octet pour les entiers (varint ou octet), les chaines et les conteneurs (leur compte ou leur
// longueur), quatre ou huit pour les flottants, trois pour une map (deux types puis un compte).
// Un type inconnu vaut un octet : `readValue` le refusera de toute facon.
func coutMinimalDe(typ byte) int {
	switch typ {
	case btFloat:
		return 4
	case btDouble:
		return 8
	case btMap:
		return 3
	default:
		return 1
	}
}

// readValue décode une valeur du type donné à la position courante.
func (d *decoder) readValue(typ byte) (Value, error) {
	if err := d.enter(); err != nil {
		return Value{}, err
	}
	defer d.leave()
	switch typ {
	case btBool, btUint8:
		b, err := d.readByte()
		return Value{Type: typ, Uint: uint64(b)}, err
	case btInt8:
		b, err := d.readByte()
		return Value{Type: typ, Int: int64(int8(b))}, err
	case btUint16, btUint32, btUint64:
		u, err := d.readVarint()
		return Value{Type: typ, Uint: u}, err
	case btInt16, btInt32, btInt64:
		u, err := d.readVarint()
		return Value{Type: typ, Int: zigzag(u)}, err
	case btFloat:
		raw, err := d.readBytes(4)
		if err != nil {
			return Value{}, err
		}
		return Value{Type: typ, Float: float64(math.Float32frombits(binary.LittleEndian.Uint32(raw)))}, nil
	case btDouble:
		raw, err := d.readBytes(8)
		if err != nil {
			return Value{}, err
		}
		return Value{Type: typ, Float: math.Float64frombits(binary.LittleEndian.Uint64(raw))}, nil
	case btString, btWString:
		return d.readStr(typ)
	case btStruct:
		return d.readStruct()
	case btList, btSet:
		return d.readList(typ)
	case btMap:
		return d.readMap()
	default:
		return Value{}, fmt.Errorf("cb2: unknown Bond type %d at %d", typ, d.pos)
	}
}

func (d *decoder) readStr(typ byte) (Value, error) {
	n, err := d.readVarint()
	if err != nil {
		return Value{}, err
	}
	width := 1
	if typ == btWString {
		width = 2
	}
	count, err := d.borneCompte(n, width)
	if err != nil {
		return Value{}, err
	}
	raw, err := d.readBytes(count * width)
	if err != nil {
		return Value{}, err
	}
	if typ == btString {
		return Value{Type: typ, Str: string(raw)}, nil
	}
	runes := make([]rune, 0, count)
	for i := 0; i+1 < len(raw); i += 2 {
		runes = append(runes, rune(binary.LittleEndian.Uint16(raw[i:i+2])))
	}
	return Value{Type: typ, Str: string(runes)}, nil
}

func (d *decoder) readList(typ byte) (Value, error) {
	elemType, count, err := d.readContainerHeader()
	if err != nil {
		return Value{}, err
	}
	out := Value{Type: typ, Items: make([]Value, 0, count)}
	for i := range count {
		item, err := d.readValue(elemType)
		if err != nil {
			return Value{}, fmt.Errorf("cb2: item %d/%d: %w", i, count, err)
		}
		out.Items = append(out.Items, item)
	}
	return out, nil
}

func (d *decoder) readMap() (Value, error) {
	keyType, err := d.readByte()
	if err != nil {
		return Value{}, err
	}
	valType, err := d.readByte()
	if err != nil {
		return Value{}, err
	}
	brut, err := d.readVarint()
	if err != nil {
		return Value{}, err
	}
	count, err := d.borneCompte(brut, coutMinimalDe(keyType&0x1F)+coutMinimalDe(valType&0x1F))
	if err != nil {
		return Value{}, err
	}
	out := Value{Type: btMap, Pairs: make([]KeyValue, 0, count)}
	for range count {
		k, err := d.readValue(keyType & 0x1F)
		if err != nil {
			return Value{}, err
		}
		v, err := d.readValue(valType & 0x1F)
		if err != nil {
			return Value{}, err
		}
		out.Pairs = append(out.Pairs, KeyValue{Key: k, Val: v})
	}
	return out, nil
}

// readStruct décode un struct CompactBinary v2 : longueur varint puis champs
// jusqu'à BT_STOP. La longueur est vérifiée — un écart est une erreur dure.
func (d *decoder) readStruct() (Value, error) {
	if err := d.enter(); err != nil {
		return Value{}, err
	}
	defer d.leave()
	length, err := d.readVarint()
	if err != nil {
		return Value{}, err
	}
	// Comparee AVANT la conversion : `int(length)` d un varint >= 2^63 serait negatif et la
	// fin calculee passerait sous la position courante.
	if length > uint64(len(d.buf)-d.pos) {
		return Value{}, fmt.Errorf("%w: struct of %d bytes overflows at %d", ErrCompteHorsBornes, length, d.pos)
	}
	end := d.pos + int(length)
	out := Value{Type: btStruct, Fields: make(map[uint16]Value)}
	for d.pos < end {
		typ, id, err := d.readTag()
		if err != nil {
			return Value{}, err
		}
		if typ == btStop {
			break
		}
		if typ == btStopBase {
			continue
		}
		val, err := d.readValue(typ)
		if err != nil {
			return Value{}, fmt.Errorf("cb2: champ %d (type %d): %w", id, typ, err)
		}
		out.Fields[id] = val
	}
	if d.pos != end {
		return Value{}, fmt.Errorf("cb2: struct improperly terminated (pos %d, expected end %d)", d.pos, end)
	}
	return out, nil
}

// DecodeRoot décode un document Bond CompactBinary v2 complet (struct racine
// longueur-préfixée). Erreur si des octets résiduels subsistent.
func DecodeRoot(buf []byte) (Value, error) {
	d := &decoder{buf: buf, maxDepth: MaxDepth}
	root, err := d.readStruct()
	if err != nil {
		return Value{}, err
	}
	if d.pos != len(buf) {
		return Value{}, fmt.Errorf("cb2: %d residual bytes after the root", len(buf)-d.pos)
	}
	return root, nil
}
