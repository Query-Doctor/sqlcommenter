// Package callsite finds the application function that issued a statement
// and renders the trailing SQL comment naming it. The database/sql wrapper and
// the pgx wrapper share it, so both write the same tags the same way. The
// comment format matches the Node sqlcommenter packages byte for byte.
package callsite

import (
	"context"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// defaultSkipPrefixes are packages that sit between application code and the
// database often enough to skip without configuration: GORM and its drivers
// (gorm.io), ent (entgo.io) and the migration library it runs (ariga.io/atlas),
// bun and its dialects, and sqlx.
var defaultSkipPrefixes = []string{
	"runtime",
	"gorm.io",
	"entgo.io",
	"ariga.io/atlas",
	"github.com/uptrace/bun",
	"github.com/jmoiron/sqlx",
}

// entModule is the module whose presence in the build turns on skipping the
// code ent generates into the application's own module.
const entModule = "entgo.io/ent"

// maxDepth bounds the stack walk. database/sql alone puts about ten frames
// between the driver and the application.
const maxDepth = 64

var selfPackage = reflect.TypeOf(Resolver{}).PkgPath()

// Config says which integration is tagging and which frames are not the
// application.
type Config struct {
	// Driver is the fixed db_driver tag value naming the integration.
	Driver string
	// SkipPackages are import paths skipped exactly: the integration's own
	// packages and the driver.
	SkipPackages []string
	// SkipPrefixes are import paths skipped with every package below them,
	// on top of the runtime and gorm.io.
	SkipPrefixes []string
	// GeneratedFiles are file base names whose methods on a type named
	// Queries are generated query code, like files ending in .sql.go.
	GeneratedFiles []string
}

// Resolver finds the application frame that issued a statement and renders
// its comment. It is safe for concurrent use.
type Resolver struct {
	driver         string
	skipExact      map[string]bool
	skipPrefixes   []string
	generatedFiles []string
	mainPath       string
	modRoot        string
	cwd            string
	driverOnly     string
	usesEnt        bool // entModule is in the build
	noCache        bool // benchmark only
	// modules maps the path of each module in the build to whether its
	// code was downloaded (see downloaded).
	modules map[string]bool
	// sites caches, per program counter, either "every frame at this PC is
	// skipped" or the comment for the first application frame at this PC. A
	// PC is a code address, so the cache is bounded by the size of the binary.
	sites sync.Map // uintptr -> site
}

type site struct {
	skip    bool
	comment string
}

// New returns a Resolver for c.
func New(c Config) *Resolver {
	r := &Resolver{
		driver:         c.Driver,
		skipExact:      map[string]bool{selfPackage: true},
		skipPrefixes:   append(append([]string(nil), defaultSkipPrefixes...), c.SkipPrefixes...),
		generatedFiles: c.GeneratedFiles,
		driverOnly:     serializeTags([][2]string{{"db_driver", c.Driver}}),
	}
	for _, p := range c.SkipPackages {
		if p != "" {
			r.skipExact[p] = true
		}
	}
	if bi, ok := debug.ReadBuildInfo(); ok {
		r.mainPath = bi.Main.Path
		r.modules = buildModules(bi)
		_, r.usesEnt = r.modules[entModule]
	}
	if wd, err := os.Getwd(); err == nil {
		r.cwd = filepath.ToSlash(wd)
		r.modRoot = findModuleRoot(wd)
	}
	return r
}

// DisableCache makes the Resolver walk the stack on every statement, for the
// benchmarks that measure what the cache saves. Call it before first use.
func (r *Resolver) DisableCache() { r.noCache = true }

// Comment returns the comment for the current call stack. skip is the number
// of frames, starting with the caller of Comment, to leave out without
// inspecting them.
func (r *Resolver) Comment(skip int) string {
	return r.comment(skip + 1)
}

// Tag appends the comment for the current call stack to sql, before a
// trailing ';', unless sql already ends with a comment. skip is the number of
// frames, starting with the caller of Tag, to leave out without inspecting
// them.
func (r *Resolver) Tag(sql string, skip int) string {
	if HasTrailingComment(sql) {
		return sql
	}
	return AppendComment(sql, r.comment(skip+1))
}

// RequestComment is Comment with the route and method of the request ctx
// carries, if any, added to it.
func (r *Resolver) RequestComment(ctx context.Context, skip int) string {
	pattern, method := route.FromContext(ctx)
	return withRequest(r.comment(skip+1), pattern, method)
}

// TagRequest is Tag with the route and method of the request ctx carries, if
// any, added to the comment.
func (r *Resolver) TagRequest(ctx context.Context, sql string, skip int) string {
	if HasTrailingComment(sql) {
		return sql
	}
	pattern, method := route.FromContext(ctx)
	return AppendComment(sql, withRequest(r.comment(skip+1), pattern, method))
}

// findModuleRoot returns the nearest directory at or above dir holding a
// go.mod, or "" if there is none (a deployed binary usually runs without
// its sources).
func findModuleRoot(dir string) string {
	for {
		if fi, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil && !fi.IsDir() {
			return filepath.ToSlash(dir)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

// comment returns the tag comment for the current call stack. skip counts the
// frames above the caller of comment to leave out without inspecting them.
func (r *Resolver) comment(skip int) string {
	if r.noCache {
		return r.commentUncached(skip + 1)
	}
	// Unwinding costs per frame and stops when the buffer is full. The
	// application frame is usually within the first 16, so look there before
	// unwinding the rest of a deep stack.
	var pcs [maxDepth]uintptr
	n := runtime.Callers(skip+2, pcs[:16])
	for _, pc := range pcs[:n] {
		if s := r.site(pc); !s.skip {
			return s.comment
		}
	}
	if n < 16 {
		return r.driverOnly
	}
	n = runtime.Callers(skip+2+16, pcs[:])
	for _, pc := range pcs[:n] {
		if s := r.site(pc); !s.skip {
			return s.comment
		}
	}
	return r.driverOnly
}

func (r *Resolver) site(pc uintptr) site {
	if v, ok := r.sites.Load(pc); ok {
		return v.(site)
	}
	s := site{skip: true}
	// One PC can expand to several frames when calls were inlined.
	frames := runtime.CallersFrames([]uintptr{pc})
	for {
		f, more := frames.Next()
		if !r.SkipFrame(f) {
			s = site{comment: r.render(f)}
			break
		}
		if !more {
			break
		}
	}
	r.sites.Store(pc, s)
	return s
}

// commentUncached is comment without the per-PC cache, for the benchmark that
// measures what the cache saves.
func (r *Resolver) commentUncached(skip int) string {
	var pcs [maxDepth]uintptr
	n := runtime.Callers(skip+2, pcs[:])
	frames := runtime.CallersFrames(pcs[:n])
	for {
		f, more := frames.Next()
		if !r.SkipFrame(f) {
			return r.render(f)
		}
		if !more {
			return r.driverOnly
		}
	}
}

func (r *Resolver) render(f runtime.Frame) string {
	file := relativize(f.File, packagePath(f.Function), r.mainPath, r.modRoot, r.cwd) + ":" + strconv.Itoa(f.Line)
	return serializeTags([][2]string{
		{"db_driver", r.driver},
		{"file", file},
		{"func_name", funcName(f.Function)},
	})
}

// SkipFrame reports whether f is not application code: the runtime, the
// standard library, a downloaded module, a skipped package or generated
// query code.
func (r *Resolver) SkipFrame(f runtime.Frame) bool {
	if f.Function == "" {
		return true
	}
	if strings.HasSuffix(f.File, ".sql.go") || strings.HasSuffix(f.File, ".gen.go") {
		return true
	}
	if r.generatedFile(f) {
		return true
	}
	pkg := packagePath(f.Function)
	if r.skipExact[pkg] || r.entGenerated(pkg) || r.downloadedPackage(pkg) {
		return true
	}
	for _, p := range r.skipPrefixes {
		if pkg == p || strings.HasPrefix(pkg, p+"/") {
			return true
		}
	}
	return r.standardLibrary(pkg)
}

// buildModules maps the path of every module in bi to whether its code was
// downloaded. The main module was not.
func buildModules(bi *debug.BuildInfo) map[string]bool {
	m := make(map[string]bool, len(bi.Deps)+1)
	for _, d := range bi.Deps {
		m[d.Path] = downloaded(d)
	}
	if bi.Main.Path != "" {
		m[bi.Main.Path] = false
	}
	return m
}

// downloaded reports whether a dependency's code came from a download (the
// module cache, or a vendor directory filled from it): a library, whose
// files are not the application's. A dependency replaced by a local
// directory, or a module of the go.work workspace, is the application's own
// code; the build reports its version as "(devel)".
func downloaded(d *debug.Module) bool {
	if d.Replace != nil {
		d = d.Replace
	}
	return d.Version != "" && d.Version != "(devel)"
}

// downloadedPackage reports whether pkg belongs to a downloaded module: the
// module with the longest path that is pkg or a parent of it, since a module
// can sit inside another's path.
func (r *Resolver) downloadedPackage(pkg string) bool {
	for p := pkg; ; {
		if lib, ok := r.modules[p]; ok {
			return lib
		}
		i := strings.LastIndexByte(p, '/')
		if i < 0 {
			return false
		}
		p = p[:i]
	}
}

// generatedFile reports whether f is a method on Queries in one of the
// configured generated files, such as the batch file a query generator writes
// next to its .sql.go files.
func (r *Resolver) generatedFile(f runtime.Frame) bool {
	if len(r.generatedFiles) == 0 || !strings.Contains(f.Function, ".(*Queries).") {
		return false
	}
	base := path.Base(f.File)
	for _, g := range r.generatedFiles {
		if base == g {
			return true
		}
	}
	return false
}

// entGenerated reports whether pkg holds code ent generates, in a program
// built with ent. ent writes it into the application's module, by default as
// a package named ent with one package per entity and a few more (migrate,
// hook, privacy) directly below it; the hand-written schema package sits
// there too. So the rule is: a package named ent, or one directly below a
// package named ent, other than schema. Only the path below the main module
// root counts, so a module itself named .../ent keeps its packages. Matching
// the import path, rather than the "Code generated" header of the source,
// works in a deployed binary that has no sources, and gives the same tag
// whatever the build flags.
func (r *Resolver) entGenerated(pkg string) bool {
	if !r.usesEnt {
		return false
	}
	if sub, ok := moduleSubdir(pkg, r.mainPath); ok {
		pkg = sub
	}
	elems := strings.Split(pkg, "/")
	last := len(elems) - 1
	return elems[last] == "ent" || last > 0 && elems[last-1] == "ent" && elems[last] != "schema"
}

// standardLibrary reports whether pkg belongs to the standard library: its
// first path element has no dot, and it is not the main package or part of
// the main module (whose path may also lack a dot, as in "module shop").
func (r *Resolver) standardLibrary(pkg string) bool {
	first, _, _ := strings.Cut(pkg, "/")
	if strings.IndexByte(first, '.') >= 0 || pkg == "main" || pkg == "command-line-arguments" {
		return false
	}
	_, inMain := moduleSubdir(pkg, r.mainPath)
	return !inMain
}

// moduleSubdir returns the directory of pkg relative to the root of module
// mod, treating an external test package ("x_test") as its package.
func moduleSubdir(pkg, mod string) (string, bool) {
	if mod == "" {
		return "", false
	}
	pkg = strings.TrimSuffix(pkg, "_test")
	if pkg == mod {
		return "", true
	}
	if strings.HasPrefix(pkg, mod+"/") {
		return pkg[len(mod)+1:], true
	}
	return "", false
}

// packagePath returns the import path of a runtime function name such as
// "github.com/acme/shop/handlers.(*Server).GetUser.func1".
func packagePath(fn string) string {
	slash := strings.LastIndexByte(fn, '/')
	dot := strings.IndexByte(fn[slash+1:], '.')
	if dot < 0 {
		return unescapeSymbol(fn)
	}
	return unescapeSymbol(fn[:slash+1+dot])
}

// funcName shortens a runtime function name to "<last import path
// element>.<function>", for example "handlers.(*Server).GetUser". Closure
// suffixes (.func1, .2, .gowrap1, .deferwrap1), method value suffixes (-fm)
// and generic markers ([...]) are removed, so a closure reports the named
// function that encloses it.
func funcName(fn string) string {
	name := fn[strings.LastIndexByte(fn, '/')+1:]
	if dot := strings.IndexByte(name, '.'); dot > 0 {
		name = unescapeSymbol(name[:dot]) + name[dot:]
	}
	name = strings.ReplaceAll(name, "[...]", "")
	name = strings.TrimSuffix(name, "-fm")
	for {
		dot := strings.LastIndexByte(name, '.')
		if dot <= 0 || strings.IndexByte(name[:dot], '.') < 0 || !closureSegment(name[dot+1:]) {
			break
		}
		name = name[:dot]
	}
	return strings.TrimSuffix(name, ".")
}

func closureSegment(seg string) bool {
	for _, p := range []string{"func", "gowrap", "deferwrap"} {
		if strings.HasPrefix(seg, p) {
			seg = seg[len(p):]
			break
		}
	}
	if seg == "" {
		return false
	}
	for i := 0; i < len(seg); i++ {
		if seg[i] < '0' || seg[i] > '9' {
			return false
		}
	}
	return true
}

// unescapeSymbol undoes the linker's %xx escaping of an import path in a
// symbol name (a "." in the last path element is written as %2e).
func unescapeSymbol(s string) string {
	if strings.IndexByte(s, '%') < 0 {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			if v, ok := unhex(s[i+1]); ok {
				if w, ok := unhex(s[i+2]); ok {
					b.WriteByte(v<<4 | w)
					i += 2
					continue
				}
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func unhex(c byte) (byte, bool) {
	switch {
	case '0' <= c && c <= '9':
		return c - '0', true
	case 'a' <= c && c <= 'f':
		return c - 'a' + 10, true
	case 'A' <= c && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

// relativize makes a frame's file relative to the main module root, so a call
// site reads the same whatever the build flags and working directory:
//   - under -trimpath the file starts with the main module path, which is cut;
//   - for a package of the main module, its directory inside the module is
//     known from the import path, which locates the module root on disk;
//   - otherwise (the main package, other modules) a file under the go.mod
//     directory found from the working directory, or under the working
//     directory itself, is made relative to it.
//
// Anything else is returned unchanged, so usually absolute.
func relativize(file, pkg, mainPath, modRoot, cwd string) string {
	if mainPath != "" && strings.HasPrefix(file, mainPath+"/") {
		return file[len(mainPath)+1:]
	}
	if sub, ok := moduleSubdir(pkg, mainPath); ok {
		dir := path.Dir(file)
		if sub == "" {
			return path.Base(file)
		}
		if strings.HasSuffix(dir, "/"+sub) {
			return file[len(dir)-len(sub):]
		}
	}
	for _, base := range []string{modRoot, cwd} {
		if base != "" && base != "/" && strings.HasPrefix(file, base+"/") {
			return file[len(base)+1:]
		}
	}
	return file
}
