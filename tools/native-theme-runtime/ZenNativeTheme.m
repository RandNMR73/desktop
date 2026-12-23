/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

#import <AppKit/AppKit.h>
#import <MetalKit/MetalKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#import <simd/simd.h>
#include <math.h>
#import "ZenNativeToast.h"
#import "ZenDynamicTheme.h"

// Optional bundle-local renderer. No hooks, swizzling, profile paths, or input
// interception. JS checks frame readiness only during an invalidation; there
// are no asynchronous ctypes callbacks into Gecko's JavaScript runtime.
static const char surfaceKey;
static const char floatingSidebarKey;
static const char sidebarControlsKey;
static const char sidebarHoldKey;
static BOOL stopped;

// AppKit's medium system face need not have CSS weight 500 (it is 510 on
// macOS 26). Measure the same 13pt attributed label used by the scoped pill,
// then round its alignment width to the destination display's pixel grid.
int zen_command_scope_metrics_version(void) { return 1; }
int zen_command_scope_metrics(const char *utf8, double scale, double *out, uint32_t count) {
  if (![NSThread isMainThread] || stopped || !utf8 || !out || count != 3 ||
      !isfinite(scale) || scale < 0.5 || scale > 8 || strnlen(utf8, 4097) > 4096) return 1;
  NSString *text = [NSString stringWithUTF8String:utf8];
  if (!text || !text.length || text.length > 512) return 2;
  NSFont *font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
  NSAttributedString *label = [[NSAttributedString alloc] initWithString:text
    attributes:@{NSFontAttributeName:font}];
  NSSize size = label.size;
  NSDictionary *variation = CFBridgingRelease(CTFontCopyVariation((__bridge CTFontRef)font));
  NSNumber *weight = variation[@(0x77676874)]; // OpenType 'wght'.
  double cssWeight = weight ? weight.doubleValue : 500;
  if (!isfinite(size.width) || size.width < 0 || size.width > 32768 ||
      !isfinite(size.height) || size.height <= 0 || size.height > 128 ||
      !isfinite(cssWeight) || cssWeight < 1 || cssWeight > 1000) return 3;
  out[0] = ceil(size.width * scale) / scale;
  out[1] = ceil(size.height * scale) / scale;
  out[2] = cssWeight;
  return 0;
}

@interface ZenThemeResources : NSObject
@property id<MTLDevice> device;
@property id<MTLCommandQueue> queue;
@property id<MTLRenderPipelineState> pipeline;
@property id<MTLRenderPipelineState> regionPipeline;
@property NSArray *blendPipelines;
@property NSAppearance *themeAppearance;
@property id<MTLRenderPipelineState> dynamicPipeline;
@property id<MTLRenderPipelineState> dynamicRegionPipeline;
@property NSArray<id<MTLTexture>> *fields;
@property NSArray<NSNumber *> *grains;
@property NSArray<NSString *> *materials;
@property NSUInteger littleIndex;
@property NSArray *toastPalettes;
@property id<MTLTexture> grain;
@property NSDictionary<NSString *, id<MTLTexture>> *textures;
@property NSArray<NSString *> *textureNames;
- (instancetype)initWithURL:(NSURL *)url;
@end

// Read a bounded regular file; never follow resource symlinks outside the app.
static NSData *Read(NSURL *root, NSString *name, NSUInteger limit) {
  NSURL *url = [root URLByAppendingPathComponent:name];
  NSDictionary *values = [url resourceValuesForKeys:@[NSURLIsRegularFileKey,
    NSURLIsSymbolicLinkKey, NSURLFileSizeKey] error:NULL];
  if (![values[NSURLIsRegularFileKey] boolValue] ||
      [values[NSURLIsSymbolicLinkKey] boolValue] ||
      [values[NSURLFileSizeKey] unsignedLongLongValue] > limit) return nil;
  return [NSData dataWithContentsOfURL:url];
}

@implementation ZenThemeResources
- (instancetype)initWithURL:(NSURL *)url {
  if (!(self = [super init])) return nil;
  NSData *data = Read(url, @"themes.json", 262144);
  id model = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
  if (![model isKindOfClass:NSDictionary.class] || ![model[@"version"] isEqual:@1] ||
      ![model[@"themes"] isKindOfClass:NSArray.class]) return nil;
  NSArray *themes = model[@"themes"];
  if (!themes.count || themes.count > 64) return nil;
  NSString *appearance = model[@"appearance"];
  if ([appearance isEqual:@"dark"] || [appearance isEqual:@"light"]) {
    self.themeAppearance = [NSAppearance appearanceNamed:[appearance isEqual:@"dark"]
      ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
  }
  self.device = MTLCreateSystemDefaultDevice();
  if (!self.device) return nil;
  self.queue = [self.device newCommandQueue];
  // Validate the library location before asking Metal to open it.
  if (!Read(url, @"theme.metallib", 4194304)) return nil;
  id<MTLLibrary> library = [self.device newLibraryWithURL:
    [url URLByAppendingPathComponent:@"theme.metallib"] error:NULL];
  if (!library || !self.queue) return nil;
  BOOL importedTextures = model[@"textureImages"] != nil;
  if (importedTextures && ![model[@"textureImages"] isEqual:@1]) return nil;
  MTLRenderPipelineDescriptor *desc = [MTLRenderPipelineDescriptor new];
  desc.vertexFunction = [library newFunctionWithName:@"themeVertex"];
  desc.fragmentFunction = [library newFunctionWithName:importedTextures
    ? @"themeTextureFragment" : @"themeFragment"];
  if (!desc.vertexFunction || !desc.fragmentFunction) return nil;
  desc.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA16Float;
  self.pipeline = [self.device newRenderPipelineStateWithDescriptor:desc error:NULL];
  if (!self.pipeline) return nil;
  // Older shader bundles still support the main window. Only the optional
  // floating surface requires the window-coordinate vertex entry point.
  id<MTLFunction> regionVertex = [library newFunctionWithName:@"themeRegionVertex"];
  if (regionVertex) {
    desc.vertexFunction = regionVertex;
    self.regionPipeline = [self.device newRenderPipelineStateWithDescriptor:desc error:NULL];
  }
  desc.vertexFunction = [library newFunctionWithName:@"themeVertex"];
  desc.fragmentFunction = [library newFunctionWithName:importedTextures
    ? @"themeDynamicTextureFragment" : @"themeDynamicFragment"];
  if (desc.fragmentFunction) self.dynamicPipeline = [self.device newRenderPipelineStateWithDescriptor:desc error:NULL];
  if (regionVertex && desc.fragmentFunction) {
    desc.vertexFunction = regionVertex;
    self.dynamicRegionPipeline = [self.device newRenderPipelineStateWithDescriptor:desc error:NULL];
  }
  NSMutableArray *blends = [NSMutableArray array];
  desc.colorAttachments[0].blendingEnabled = YES;
  desc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorBlendAlpha;
  desc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusBlendAlpha;
  desc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorBlendAlpha;
  desc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusBlendAlpha;
  for (NSUInteger i = 0; i < 4; ++i) {
    desc.vertexFunction = [library newFunctionWithName:i % 2 ? @"themeRegionVertex" : @"themeVertex"];
    desc.fragmentFunction = [library newFunctionWithName:i >= 2
      ? (importedTextures ? @"themeDynamicTextureFragment" : @"themeDynamicFragment")
      : (importedTextures ? @"themeTextureFragment" : @"themeFragment")];
    id pipeline = desc.vertexFunction && desc.fragmentFunction
      ? [self.device newRenderPipelineStateWithDescriptor:desc error:NULL] : nil;
    [blends addObject:pipeline ?: NSNull.null];
  }
  self.blendPipelines = blends;
  NSMutableArray *fields = [NSMutableArray array];
  NSMutableArray *grains = [NSMutableArray array];
  NSMutableArray *materials = [NSMutableArray array];
  NSMutableArray *toastPalettes = [NSMutableArray array];
  NSMutableArray *textureNames = [NSMutableArray array];
  NSArray *textureNamesAllowed = @[@"grain", @"sand", @"denim", @"tweed"];
  self.littleIndex = NSNotFound;
  NSUInteger total = 0;
  for (NSUInteger i = 0; i < themes.count; ++i) {
    id item = themes[i];
    if (![item isKindOfClass:NSDictionary.class]) return nil;
    if (item[@"role"]) {
      if (![item[@"role"] isEqual:@"little"] ||
          ![item[@"id"] isEqual:@"little-default-v1"] || self.littleIndex != NSNotFound) return nil;
      self.littleIndex = i;
    }
    id material = item[@"material"] ?: @"light";
    if (![material isEqual:@"light"] && ![material isEqual:@"dark"]) return nil;
    [materials addObject:material];
    [toastPalettes addObject:[item[@"toastPalette"] isKindOfClass:NSDictionary.class]
      ? item[@"toastPalette"] : NSNull.null];
    for (NSString *key in @[@"width", @"height", @"grain"]) {
      if (![item[key] isKindOfClass:NSNumber.class]) return nil;
    }
    double w = [item[@"width"] doubleValue], h = [item[@"height"] doubleValue];
    double grain = [item[@"grain"] doubleValue];
    if (!isfinite(w) || !isfinite(h) || w < 1 || h < 1 || w > 512 || h > 512 ||
        floor(w) != w || floor(h) != h || !isfinite(grain) || grain < 0 || grain > 1) return nil;
    NSString *texture = importedTextures ? item[@"texture"] : @"grain";
    if (![textureNamesAllowed containsObject:texture]) return nil;
    [textureNames addObject:texture];
    NSUInteger width = w, height = h, size = width * height * 16;
    total += size;
    if (total > 16777216) return nil;
    NSData *raw = Read(url, [NSString stringWithFormat:@"theme-%lu.rgba32f", i], size);
    if (raw.length != size) return nil;
    NSMutableData *half = [NSMutableData dataWithLength:size / 2];
    const float *input = raw.bytes;
    _Float16 *output = half.mutableBytes;
    for (NSUInteger j = 0; j < width * height * 4; ++j) {
      if (!isfinite(input[j]) || fabsf(input[j]) > 65504 ||
          (j % 4 == 3 && (input[j] < 0 || input[j] > 1))) return nil;
      output[j] = (_Float16)input[j];
    }
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:
      MTLPixelFormatRGBA16Float width:width height:height mipmapped:NO];
    td.usage = MTLTextureUsageShaderRead;
    id<MTLTexture> field = [self.device newTextureWithDescriptor:td];
    if (!field) return nil;
    [field replaceRegion:MTLRegionMake2D(0, 0, width, height) mipmapLevel:0
      withBytes:half.bytes bytesPerRow:width * 8];
    [fields addObject:field];
    [grains addObject:@(grain)];
  }
  NSData *grain = Read(url, @"grain.rgba8", 200 * 200 * 4);
  if (grain.length != 200 * 200 * 4) return nil;
  MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:
    MTLPixelFormatRGBA8Unorm width:200 height:200 mipmapped:NO];
  td.usage = MTLTextureUsageShaderRead;
  self.grain = [self.device newTextureWithDescriptor:td];
  if (!self.grain) return nil;
  [self.grain replaceRegion:MTLRegionMake2D(0, 0, 200, 200) mipmapLevel:0
    withBytes:grain.bytes bytesPerRow:800];
  if (importedTextures) {
    NSMutableDictionary *textures = [NSMutableDictionary dictionary];
    for (NSString *name in textureNamesAllowed) {
      NSData *pixels = Read(url, [NSString stringWithFormat:@"texture-%@.rgba8", name], 160000);
      if (pixels.length != 160000) return nil;
      const uint8_t *bytes = pixels.bytes;
      for (NSUInteger i = 0; i < pixels.length; i += 4)
        if (bytes[i] > bytes[i+3] || bytes[i+1] > bytes[i+3] || bytes[i+2] > bytes[i+3]) return nil;
      id<MTLTexture> texture = [self.device newTextureWithDescriptor:td];
      if (!texture) return nil;
      [texture replaceRegion:MTLRegionMake2D(0, 0, 200, 200) mipmapLevel:0
        withBytes:pixels.bytes bytesPerRow:800];
      textures[name] = texture;
    }
    self.textures = textures;
  }
  self.textureNames = textureNames;
  self.fields = fields;
  self.grains = grains;
  self.materials = materials;
  self.toastPalettes = toastPalettes;
  return self;
}
@end

@interface ZenThemePaint : NSObject
@property NSUInteger index;
@property BOOL dynamic;
@property ZenDynamicThemeParameters parameters;
@property float grain;
@property NSString *texture;
@end
@implementation ZenThemePaint @end

@interface ZenThemeBlend : NSObject
@property ZenThemePaint *from;
@property ZenThemePaint *to;
@property float progress;
@end
@implementation ZenThemeBlend @end

@interface ZenThemeView : MTKView <MTKViewDelegate>
@property ZenThemeResources *resources;
@property uint64_t handle;
@property uint32_t ticket;
@property NSUInteger index;
@property NSUInteger frames;
@property (nonatomic) BOOL disposed;
@property int status;
@property BOOL usesWindowCoordinates;
@property BOOL tracksWindowCoordinates;
@property vector_float4 renderCoordinates;
@property BOOL dynamic;
@property ZenDynamicThemeParameters dynamicParameters;
@property float dynamicGrain;
@property NSString *dynamicTexture;
@property NSAppearance *themeAppearance;
@property BOOL windowActive;
@property ZenThemeBlend *blend;
@property NSArray *activityObservers;
- (float)grainOpacity;
- (instancetype)initWithFrame:(NSRect)frame resources:(ZenThemeResources *)resources;
@end

@implementation ZenThemeView
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
- (instancetype)initWithFrame:(NSRect)frame resources:(ZenThemeResources *)resources {
  if (!(self = [super initWithFrame:frame device:resources.device])) return nil;
  self.resources = resources;
  self.renderCoordinates = (vector_float4){0, 0, 1, 1};
  self.colorPixelFormat = MTLPixelFormatRGBA16Float;
  self.clearColor = MTLClearColorMake(0, 0, 0, 0);
  self.paused = YES;
  self.enableSetNeedsDisplay = YES;
  self.autoResizeDrawable = YES;
  self.delegate = self;
  CAMetalLayer *layer = (CAMetalLayer *)self.layer;
  layer.opaque = NO;
  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceExtendedSRGB);
  layer.colorspace = space;
  CGColorSpaceRelease(space);
  return self;
}
- (void)viewDidMoveToWindow {
  [super viewDidMoveToWindow];
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [self stopObservingActivity];
  if (!self.window || self.disposed) return;
  // Arc's WindowActiveStateTracker follows key/main state through the parent
  // chain. Observe all four transitions so an owned panel stays active with
  // its browser. No timer or application-wide appearance change is needed.
  NSMutableArray *observers = [NSMutableArray array];
  __weak ZenThemeView *weakSelf = self;
  for (NSNotificationName name in @[NSWindowDidBecomeKeyNotification,
      NSWindowDidResignKeyNotification, NSWindowDidBecomeMainNotification,
      NSWindowDidResignMainNotification]) {
    [observers addObject:[center addObserverForName:name object:nil queue:nil
      usingBlock:^(NSNotification *notification) { [weakSelf windowActivityChanged:notification]; }]];
  }
  self.activityObservers = observers;
  [self windowActivityChanged:nil];
}
- (void)stopObservingActivity {
  for (id token in self.activityObservers) [NSNotificationCenter.defaultCenter removeObserver:token];
  self.activityObservers = nil;
}
- (void)windowActivityChanged:(NSNotification *)notification {
  if (self.disposed || !self.window) return;
  BOOL active = NO;
  for (NSWindow *window = self.window; window; window = window.parentWindow) {
    if (window.isKeyWindow || window.isMainWindow) { active = YES; break; }
  }
  if (active == self.windowActive) return;
  self.windowActive = active;
  // Solid themes need no GPU work. Keep the current ticket/frame ready while
  // replacing only the grain: a focus transition must not expose the fallback
  // or tear down an otherwise valid floating sidebar.
  if ([self grainOpacity] != 0) self.needsDisplay = YES;
}
- (float)grainOpacity {
  float grain = self.dynamic ? self.dynamicGrain : [self.resources.grains[self.index] floatValue];
  // The legacy opacity folded grain's alpha into every texture. Imported
  // pixels carry their own alpha, so apply only texture strength and noise.
  if (self.resources.textures) grain /= (66.f / 255);
  return grain * (self.windowActive ? 1.f : .25f);
}
- (id<MTLTexture>)overlayTexture {
  if (!self.resources.textures) return self.resources.grain;
  NSString *name = self.dynamic ? self.dynamicTexture : self.resources.textureNames[self.index];
  return self.resources.textures[name ?: @"grain"];
}
- (void)setDisposed:(BOOL)disposed {
  _disposed = disposed;
  if (disposed) [self stopObservingActivity];
}
- (void)dealloc {
  for (id token in _activityObservers) [NSNotificationCenter.defaultCenter removeObserver:token];
}
- (void)mtkView:(MTKView *)view drawableSizeWillChange:(CGSize)size {
  if (!self.disposed) { self.status = 0; self.needsDisplay = YES; }
}
- (void)layout {
  [super layout];
  if (!self.tracksWindowCoordinates || self.disposed || !self.window) return;
  NSView *content = self.window.contentView;
  const NSRect bounds = content.bounds;
  if (NSWidth(bounds) <= 0 || NSHeight(bounds) <= 0) return;
  const NSRect frame = [content convertRect:self.bounds fromView:self];
  // Arc's region layout retains its last visible crop when the model frame
  // leaves the window. A spring moves the presentation layer after AppKit has
  // already parked that model frame offscreen; resampling the hidden location
  // would change the Space colors while the sidebar is still sliding out.
  if (!NSIntersectsRect(frame, bounds)) return;
  vector_float4 coordinates = {
    (NSMinX(frame) - NSMinX(bounds)) / NSWidth(bounds),
    (NSMaxY(bounds) - NSMaxY(frame)) / NSHeight(bounds),
    (NSMaxX(frame) - NSMinX(bounds)) / NSWidth(bounds),
    (NSMaxY(bounds) - NSMinY(frame)) / NSHeight(bounds)};
  if (!simd_equal(coordinates, self.renderCoordinates)) {
    self.renderCoordinates = coordinates;
    self.status = 0;
    self.needsDisplay = YES;
  }
}
- (void)report:(int)status ticket:(uint32_t)ticket {
  if (self.disposed || self.ticket != ticket || stopped) return;
  self.status = status == 0 ? 1 : -1;
}
- (void)drawInMTKView:(MTKView *)view {
  if (self.disposed || stopped || !self.ticket) return;
  uint32_t ticket = self.ticket;
  MTLRenderPassDescriptor *pass = self.currentRenderPassDescriptor;
  id<CAMetalDrawable> drawable = self.currentDrawable;
  if (!pass || !drawable || self.drawableSize.width <= 0 || self.drawableSize.height <= 0) {
    // A minimized window can draw after becoming visible. JS retains its CSS
    // fallback until a successful command completes, without polling/timers.
    return;
  }
  vector_float4 coordinates = self.renderCoordinates;
  vector_float2 fullSize = {self.drawableSize.width, self.drawableSize.height};
  if (self.usesWindowCoordinates) {
    vector_float2 span = coordinates.zw - coordinates.xy;
    if (!self.resources.regionPipeline || !simd_all(isfinite(coordinates)) ||
        !simd_all(span > 0)) { [self report:-1 ticket:ticket]; return; }
    fullSize /= span;
  }
  float k = fullSize.y / fullSize.x;
  float axis = k <= 1 ? (1 - .5f*k + .5f*k*k) / (1 + k*k) : (.5f*k + .5f) / (1 + k*k);
  struct { float axis; float grain; vector_float2 repeats; } params = {
    axis, [self grainOpacity],
    fullSize / 200};
  id<MTLCommandBuffer> command = [self.resources.queue commandBuffer];
  id<MTLRenderCommandEncoder> encoder = [command renderCommandEncoderWithDescriptor:pass];
  if (!command || !encoder) { [self report:-1 ticket:ticket]; return; }
  ZenThemeBlend *blend = self.blend;
  for (NSUInteger i = 0; i < (blend ? 2 : 1); ++i) {
    ZenThemePaint *paint = blend ? (i ? blend.to : blend.from) : nil;
    BOOL dynamic = paint ? paint.dynamic : self.dynamic;
    NSUInteger index = paint ? paint.index : self.index;
    id<MTLRenderPipelineState> pipeline = self.usesWindowCoordinates
      ? (dynamic ? self.resources.dynamicRegionPipeline : self.resources.regionPipeline)
      : (dynamic ? self.resources.dynamicPipeline : self.resources.pipeline);
    if (i) {
      pipeline = self.resources.blendPipelines[(dynamic ? 2 : 0) + (self.usesWindowCoordinates ? 1 : 0)];
      [encoder setBlendColorRed:0 green:0 blue:0 alpha:blend.progress];
    }
    [encoder setRenderPipelineState:pipeline];
    if (self.usesWindowCoordinates)
      [encoder setVertexBytes:&coordinates length:sizeof(coordinates) atIndex:0];
    if (dynamic) {
      ZenDynamicThemeParameters parameters = paint ? paint.parameters : self.dynamicParameters;
      [encoder setFragmentBytes:&parameters length:sizeof(parameters) atIndex:1];
    } else {
      [encoder setFragmentTexture:self.resources.fields[index] atIndex:0];
    }
    id<MTLTexture> overlay = [self overlayTexture];
    if (paint) {
      params.grain = dynamic ? paint.grain : [self.resources.grains[index] floatValue];
      if (self.resources.textures) params.grain /= (66.f / 255);
      params.grain *= self.windowActive ? 1.f : .25f;
      overlay = self.resources.textures
        ? self.resources.textures[dynamic ? paint.texture : self.resources.textureNames[index]]
        : self.resources.grain;
    }
    [encoder setFragmentTexture:overlay atIndex:1];
    [encoder setFragmentBytes:&params length:sizeof(params) atIndex:0];
    [encoder drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
  }
  [encoder endEncoding];
  [command presentDrawable:drawable];
  __weak ZenThemeView *weakSelf = self;
  [command addCompletedHandler:^(id<MTLCommandBuffer> buffer) {
    int status = buffer.status == MTLCommandBufferStatusCompleted ? 0 : -1;
    dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf report:status ticket:ticket]; });
  }];
  [command commit];
  ++self.frames;
}
@end

// The fresh Little panel shares AppKit's within-window popover material with
// the reference. Its wash and two borders are siblings of the effect view so
// they are not processed as vibrant content. Geometry is supplied by Gecko.
// Keep the shadow in Core Animation: its radius is not a CSS blur radius.
@interface ZenLittleShadowView : NSView
@property CALayer *shadowLayer;
@property NSVisualEffectView *panelMaterial;
@property NSView *panelDecoration;
@property CALayer *panelWash;
@property CALayer *outerBorder;
@property CALayer *innerBorder;
@property NSRect panelRect;
@property CGFloat panelRadius;
@property NSUInteger updates;
@property CALayer *rowsClip;
@property CALayer *selectedFill;
@property CALayer *hoverFill;
@property CALayer *scopeFill;
@property NSDictionary *fillRequest;
@property NSUInteger fillUpdates;
@property CGFloat fillScale;
@end
@implementation ZenLittleShadowView
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
- (instancetype)initWithFrame:(NSRect)frame {
  if (!(self = [super initWithFrame:frame])) return nil;
  self.wantsLayer = YES;
  self.layer.masksToBounds = YES;
  self.shadowLayer = CALayer.layer;
  self.shadowLayer.shadowColor = NSColor.blackColor.CGColor;
  self.shadowLayer.shadowOpacity = 0.5;
  self.shadowLayer.shadowRadius = 48;
  // This view uses AppKit's unflipped coordinates; positive screen Y is down.
  self.shadowLayer.shadowOffset = CGSizeMake(0, -24);
  [self.layer addSublayer:self.shadowLayer];
  self.panelMaterial = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
  self.panelMaterial.wantsLayer = YES;
  self.panelMaterial.material = NSVisualEffectMaterialPopover;
  self.panelMaterial.blendingMode = NSVisualEffectBlendingModeWithinWindow;
  self.panelMaterial.state = NSVisualEffectStateFollowsWindowActiveState;
  self.panelMaterial.emphasized = NO;
  self.panelMaterial.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
  self.panelMaterial.layer.cornerCurve = kCACornerCurveContinuous;
  self.panelMaterial.layer.masksToBounds = YES;
  [self addSubview:self.panelMaterial];
  self.panelDecoration = [[NSView alloc] initWithFrame:NSZeroRect];
  self.panelDecoration.wantsLayer = YES;
  [self addSubview:self.panelDecoration];
  self.panelWash = CALayer.layer;
  self.panelWash.backgroundColor = [NSColor colorWithRed:0.065 green:0.065 blue:0.065 alpha:0.7].CGColor;
  self.outerBorder = CALayer.layer;
  self.outerBorder.borderColor = [NSColor.blackColor colorWithAlphaComponent:0.9].CGColor;
  self.innerBorder = CALayer.layer;
  self.innerBorder.borderColor = [NSColor.whiteColor colorWithAlphaComponent:0.23].CGColor;
  for (CALayer *layer in @[self.panelWash, self.outerBorder, self.innerBorder]) {
    layer.cornerCurve = kCACornerCurveContinuous;
    [self.panelDecoration.layer addSublayer:layer];
  }
  self.rowsClip = CALayer.layer;
  self.rowsClip.masksToBounds = YES;
  [self.panelDecoration.layer addSublayer:self.rowsClip];
  self.selectedFill = CALayer.layer;
  self.hoverFill = CALayer.layer;
  self.scopeFill = CALayer.layer;
  for (CALayer *layer in @[self.selectedFill, self.hoverFill, self.scopeFill]) {
    layer.hidden = YES;
    layer.cornerCurve = kCACornerCurveContinuous;
  }
  [self.rowsClip addSublayer:self.hoverFill];
  [self.rowsClip addSublayer:self.selectedFill];
  [self.panelDecoration.layer addSublayer:self.scopeFill];
  self.scopeFill.shadowOpacity = 1;
  return self;
}
@end

@interface ZenThemeSurface : NSVisualEffectView
@property ZenThemeView *renderer;
@property ZenLittleShadowView *littleShadow;
@end
@implementation ZenThemeSurface
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
@end

// The floating sidebar shares the owning window's Space material. Its
// controls live in a transparent Gecko popup above this decorative surface.
// Keep it inside ChildView: Gecko relies on that being the last content child.
@interface ZenFloatingSidebarSurface : NSView
@property NSImageView *shadowImage;
@property NSVisualEffectView *material;
@property NSVisualEffectView *pinnedMaterial;
@property ZenThemeView *renderer;
@property uint32_t parentTicket;
@property CGFloat scale;
@property uint64_t transitionGeneration;
@property uint32_t transitionTicket;
@property int transitionState;
@property int transitionKind;
- (void)cancelTransition;
@end
@implementation ZenFloatingSidebarSurface
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
- (BOOL)wantsUpdateLayer { return YES; }
- (BOOL)wantsDefaultClipping { return NO; }
- (void)updateLayer { self.layer.masksToBounds = NO; }
- (void)setFrameOrigin:(NSPoint)origin {
  [super setFrameOrigin:origin];
  // Origin-only movement does not resize the renderer. Refresh its visible
  // model-frame crop; layout deliberately ignores a wholly offscreen frame.
  if (self.renderer.tracksWindowCoordinates) {
    self.renderer.needsLayout = YES;
    [self.renderer layoutSubtreeIfNeeded];
  }
}
- (void)cancelTransition {
  const BOOL hadTransition = self.transitionState >= 0;
  ++self.transitionGeneration;
  self.transitionTicket = 0;
  self.transitionState = -1;
  self.transitionKind = 0;
  self.renderer.tracksWindowCoordinates = NO;
  if (hadTransition) {
    // DuringViewResize animates the NSView frame as well as its CALayer.
    // Replacing that animation prevents a cancelled transaction from moving
    // a restored floating surface on a later AppKit animation tick.
    const NSRect frame = self.frame;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
      context.duration = 0;
      self.animator.frame = frame;
    } completionHandler:nil];
  }
  for (NSView *view in @[self, self.material, self.pinnedMaterial, self.shadowImage, self.renderer])
    [view.layer removeAllAnimations];
  self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawOnSetNeedsDisplay;
  self.material.alphaValue = 1;
  self.shadowImage.alphaValue = 0.2;
  self.pinnedMaterial.alphaValue = 0;
  self.pinnedMaterial.hidden = YES;
}
@end

static ZenThemeResources *resources;
static BOOL attemptedResources;
static NSWindow *FindWindow(uint64_t handle) {
  if (![NSThread isMainThread] || stopped) return nil;
  // Never dereference a caller-supplied pointer.
  for (NSWindow *window in NSApp.windows)
    if ((uintptr_t)(__bridge void *)window == handle) return window;
  return nil;
}
static void ClearFloatingSidebar(NSWindow *window) {
  ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(window, &floatingSidebarKey);
  [surface cancelTransition];
  surface.renderer.disposed = YES;
  surface.renderer.delegate = nil;
  [surface removeFromSuperview];
  objc_setAssociatedObject(window, &floatingSidebarKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
static void ClearCommandPopup(NSWindow *window);
static void EndSidebarHold(NSWindow *window);
static void Clear(NSWindow *window) {
  EndSidebarHold(window);
  ClearFloatingSidebar(window);
  ClearCommandPopup(window);
  ZenCloseCopyToast(window);
  ZenThemeSurface *surface = objc_getAssociatedObject(window, &surfaceKey);
  surface.renderer.disposed = YES;
  surface.renderer.delegate = nil;
  [surface removeFromSuperview];
  objc_setAssociatedObject(window, &surfaceKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
#define API __attribute__((visibility("default")))
API int zen_theme_version(void) { return 1; }
API int zen_theme_material_version(void) { return 1; }
API int zen_sidebar_surface_version(void) { return 1; }
API int zen_sidebar_transition_version(void) { return 1; }
API int zen_sidebar_slide_version(void) { return 1; }

// Arc's hidden/floating frame helper selects spring preset 5: response 0.18,
// damping fraction 0.8. Its CASpringAnimation constructor derives stiffness
// and damping from the animation's mass, then uses settlingDuration.
static CASpringAnimation *SidebarSlideSpring(void) {
  CASpringAnimation *spring = [CASpringAnimation animation];
  const double frequency = 2 * M_PI / 0.18;
  spring.stiffness = spring.mass * frequency * frequency;
  spring.damping = spring.mass * 2 * frequency * 0.8;
  spring.duration = spring.settlingDuration;
  return spring;
}

API double zen_sidebar_slide_duration(void) { return SidebarSlideSpring().duration; }

static NSView *SidebarChrome(NSWindow *window) {
  if (![NSStringFromClass(window.contentView.class) isEqual:@"ZenWindowMaterialView"]) return nil;
  for (NSView *view in window.contentView.subviews)
    if ([NSStringFromClass(view.class) isEqual:@"ChildView"]) return view;
  return nil;
}

static NSImage *SidebarMask(CGFloat radius) {
  NSImage *image = [NSImage imageWithSize:NSMakeSize(radius * 2 + 1, radius * 2 + 1)
    flipped:NO drawingHandler:^BOOL(NSRect rect) {
      [NSColor.blackColor set];
      [[NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius] fill];
      return YES;
    }];
  image.capInsets = NSEdgeInsetsMake(radius, radius, radius, radius);
  image.resizingMode = NSImageResizingModeStretch;
  return image;
}

static NSImage *SidebarShadow(void) {
  static NSImage *image;
  static BOOL attempted;
  if (!attempted) {
    attempted = YES;
    NSURL *root = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"zen-native-theme"];
    NSNumber *symlink;
    [root getResourceValue:&symlink forKey:NSURLIsSymbolicLinkKey error:NULL];
    NSData *data = symlink.boolValue ? nil : Read(root, @"sidebar-shadow.tiff", 1048576);
    NSImage *candidate = data ? [[NSImage alloc] initWithData:data] : nil;
    if (NSEqualSizes(candidate.size, NSMakeSize(40, 40)) && candidate.representations.count <= 8) {
      image = candidate;
      image.capInsets = NSEdgeInsetsMake(19, 19, 20, 20);
      image.resizingMode = NSImageResizingModeTile;
    }
  }
  return image;
}

static BOOL SidebarGeometry(NSWindow *window, NSView *chrome, double x, double y,
    double width, double height, double viewportWidth, double viewportHeight,
    NSRect *frame, vector_float4 *coordinates, CGFloat *scale) {
  if (!isfinite(x) || !isfinite(y) || !isfinite(width) || !isfinite(height) ||
      !isfinite(viewportWidth) || !isfinite(viewportHeight) ||
      width <= 0 || height <= 0 || width > 4096 || height > 16384 ||
      viewportWidth <= 0 || viewportHeight <= 0 || viewportWidth > 32768 || viewportHeight > 32768 ||
      x < -width || y < -height || x + width > viewportWidth + width ||
      y + height > viewportHeight + height) return NO;
  CGFloat sx = NSWidth(window.contentView.bounds) / viewportWidth;
  CGFloat sy = NSHeight(window.contentView.bounds) / viewportHeight;
  if (!isfinite(sx) || !isfinite(sy) || sx < 0.25 || sx > 4 || fabs(sx - sy) > 0.02) return NO;
  NSRect rect = NSMakeRect(x * sx, NSHeight(window.contentView.bounds) - (y + height) * sy,
    width * sx, height * sy);
  *frame = [chrome convertRect:rect fromView:window.contentView];
  // Arc contentFillMode 1 normalizes the top-left rectangle against the window.
  *coordinates = (vector_float4){x / viewportWidth, y / viewportHeight,
    (x + width) / viewportWidth, (y + height) / viewportHeight};
  *scale = sx;
  return YES;
}

// Requests carry both the main theme ticket and a separate sidebar ticket.
// A late GPU completion can never activate a different Space or a closed host.
API int zen_sidebar_surface_apply(uint64_t handle, uint32_t parentTicket, uint32_t ticket,
    double x, double y, double width, double height, double viewportWidth, double viewportHeight) {
  NSWindow *window = FindWindow(handle);
  if (!window || !parentTicket || !ticket) return 1;
  @try {
    ZenThemeSurface *main = objc_getAssociatedObject(window, &surfaceKey);
    NSView *chrome = SidebarChrome(window);
    if (!main || !chrome || !resources.regionPipeline || !main.renderer.themeAppearance ||
        (main.renderer.dynamic && !resources.dynamicRegionPipeline) ||
        main.superview != window.contentView || main.alphaValue != 1 ||
        main.renderer.disposed || main.renderer.ticket != parentTicket || main.renderer.status < 0 ||
        (!main.renderer.dynamic && main.renderer.index == resources.littleIndex) ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) {
      ClearFloatingSidebar(window); return 2;
    }
    // Keep the presented crop while the owning Space renders its next frame.
    if (main.renderer.status != 1) return 1;
    NSRect frame;
    vector_float4 coordinates;
    CGFloat sx;
    if (!SidebarGeometry(window, chrome, x, y, width, height, viewportWidth, viewportHeight,
        &frame, &coordinates, &sx)) { ClearFloatingSidebar(window); return 3; }
    ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(window, &floatingSidebarKey);
    if (surface && surface.superview != chrome) { ClearFloatingSidebar(window); surface = nil; }
    CGFloat radius = 8;
    if (@available(macOS 26.0, *)) radius = 12;
    radius *= sx;
    BOOL changed = !surface || !NSEqualRects(surface.frame, frame) || surface.scale != sx ||
      surface.parentTicket != parentTicket ||
      surface.renderer.index != main.renderer.index || surface.renderer.status < 0 ||
      !simd_equal(surface.renderer.renderCoordinates, coordinates);
    if (!surface) {
      NSImage *shadow = SidebarShadow();
      if (!shadow) return 4;
      surface = [[ZenFloatingSidebarSurface alloc] initWithFrame:frame];
      // Arc adds the floating background beside its main background under the
      // same window view. Gecko's ChildView instead supplies VibrantLight.
      // Use the appearance already validated against this theme by the owner,
      // without changing the browser window, controls or webpage compositor.
      surface.appearance = main.renderer.themeAppearance;
      surface.wantsLayer = YES;
      surface.clipsToBounds = NO;
      surface.layer.masksToBounds = NO;
      surface.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.3].CGColor;
      surface.shadowImage = [NSImageView imageViewWithImage:shadow];
      surface.shadowImage.imageScaling = NSImageScaleAxesIndependently;
      surface.shadowImage.alphaValue = 0.2;
      surface.shadowImage.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      [surface addSubview:surface.shadowImage];
      surface.material = [[NSVisualEffectView alloc] initWithFrame:surface.bounds];
      // Match Arc's floating background: a within-window popover beneath
      // the same window-relative Space gradient and grain. Keep this
      // decorative material independent of the sidebar controls' colors.
      surface.material.material = NSVisualEffectMaterialPopover;
      surface.material.blendingMode = NSVisualEffectBlendingModeWithinWindow;
      surface.material.emphasized = YES;
      surface.material.state = NSVisualEffectStateFollowsWindowActiveState;
      surface.material.autoresizingMask = surface.shadowImage.autoresizingMask;
      [surface addSubview:surface.material];
      surface.pinnedMaterial = [[NSVisualEffectView alloc] initWithFrame:surface.bounds];
      surface.pinnedMaterial.blendingMode = NSVisualEffectBlendingModeBehindWindow;
      surface.pinnedMaterial.emphasized = YES;
      surface.pinnedMaterial.state = NSVisualEffectStateFollowsWindowActiveState;
      surface.pinnedMaterial.autoresizingMask = surface.material.autoresizingMask;
      surface.pinnedMaterial.alphaValue = 0;
      surface.pinnedMaterial.hidden = YES;
      surface.transitionState = -1;
      [surface addSubview:surface.pinnedMaterial positioned:NSWindowBelow relativeTo:surface.material];
      surface.renderer = [[ZenThemeView alloc] initWithFrame:surface.bounds resources:resources];
      if (!surface.renderer) return 5;
      surface.renderer.usesWindowCoordinates = YES;
      surface.renderer.layer.masksToBounds = YES;
      surface.renderer.autoresizingMask = surface.material.autoresizingMask;
      [surface addSubview:surface.renderer];
      surface.alphaValue = 0;
      [chrome addSubview:surface positioned:NSWindowAbove relativeTo:nil];
      objc_setAssociatedObject(window, &floatingSidebarKey, surface, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    if (surface.transitionState >= 0) [surface cancelTransition];
    surface.parentTicket = parentTicket;
    surface.renderer.blend = main.renderer.blend;
    surface.material.material = NSVisualEffectMaterialPopover;
    surface.material.blendingMode = NSVisualEffectBlendingModeWithinWindow;
    surface.material.emphasized = YES;
    surface.material.state = NSVisualEffectStateFollowsWindowActiveState;
    // Repeated geometry/theme requests can adopt a new ticket without a draw.
    // A pending command with a new ticket is resubmitted, ignoring its old completion.
    if (!changed && surface.renderer.status == 1) surface.renderer.ticket = ticket;
    if (changed || surface.renderer.ticket != ticket) {
      surface.frame = frame;
      surface.scale = sx;
      surface.layer.cornerRadius = radius;
      surface.layer.borderWidth = sx;
      surface.shadowImage.frame = NSInsetRect(surface.bounds, -10 * sx, -10 * sx);
      surface.material.maskImage = SidebarMask(radius);
      surface.pinnedMaterial.maskImage = surface.material.maskImage;
      surface.renderer.layer.cornerRadius = radius;
      surface.layer.masksToBounds = NO;
      surface.needsDisplay = YES;
      surface.appearance = main.renderer.themeAppearance;
      surface.renderer.index = main.renderer.index;
      surface.renderer.dynamic = main.renderer.dynamic;
      surface.renderer.dynamicParameters = main.renderer.dynamicParameters;
      surface.renderer.dynamicGrain = main.renderer.dynamicGrain;
      surface.renderer.dynamicTexture = main.renderer.dynamicTexture;
      surface.renderer.themeAppearance = main.renderer.themeAppearance;
      surface.renderer.renderCoordinates = coordinates;
      surface.renderer.ticket = ticket;
      surface.renderer.status = 0;
      [surface.renderer draw];
    }
    return 0;
  } @catch (NSException *exception) { ClearFloatingSidebar(window); return 6; }
}

API int zen_sidebar_surface_status(uint64_t handle, uint32_t parentTicket, uint32_t ticket) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *main = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  ZenFloatingSidebarSurface *surface = window ? objc_getAssociatedObject(window, &floatingSidebarKey) : nil;
  if (!surface || !main || surface.superview != SidebarChrome(window) ||
      surface.renderer.disposed || surface.renderer.ticket != ticket || surface.parentTicket != parentTicket ||
      main.renderer.disposed || main.renderer.status != 1 || main.renderer.ticket != parentTicket ||
      main.renderer.index != surface.renderer.index ||
      main.superview != window.contentView || main.alphaValue != 1 ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) return -1;
  return surface.renderer.status;
}

API int zen_sidebar_surface_activate(uint64_t handle, uint32_t parentTicket, uint32_t ticket) {
  if (zen_sidebar_surface_status(handle, parentTicket, ticket) != 1) return 1;
  NSWindow *window = FindWindow(handle);
  ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(window, &floatingSidebarKey);
  surface.alphaValue = 1;
  return 0;
}

// Optional floating-to-locked material/frame animation. The controller retains
// its original controls until this bounded native transaction has completed.
API int zen_sidebar_transition_start(uint64_t handle, uint32_t parentTicket, uint32_t ticket,
    double x, double y, double width, double height, double viewportWidth, double viewportHeight) {
  if (zen_sidebar_surface_status(handle, parentTicket, ticket) != 1) return 1;
  NSWindow *window = FindWindow(handle);
  ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(window, &floatingSidebarKey);
  ZenThemeSurface *main = objc_getAssociatedObject(window, &surfaceKey);
  if (surface.alphaValue != 1 || surface.transitionState >= 0) return 1;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ||
      (window.styleMask & NSWindowStyleMaskFullScreen)) return 2;
  NSRect frame;
  vector_float4 coordinates;
  CGFloat scale;
  if (!SidebarGeometry(window, SidebarChrome(window), x, y, width, height,
      viewportWidth, viewportHeight, &frame, &coordinates, &scale) || scale != surface.scale) return 3;
  @try {
    [surface cancelTransition];
    const uint64_t generation = surface.transitionGeneration;
    surface.transitionTicket = ticket;
    surface.transitionState = 0;
    surface.transitionKind = 1;
    surface.renderer.tracksWindowCoordinates = YES;
    // Arc's theme branch selects legacy Light (1) or Dark (2). The main
    // surface already resolved that same validated bundle material.
    surface.pinnedMaterial.material = main.material;
    surface.pinnedMaterial.hidden = NO;
    surface.layerContentsRedrawPolicy = NSViewLayerContentsRedrawDuringViewResize;
    __weak ZenFloatingSidebarSurface *weakSurface = surface;
    __weak NSWindow *weakWindow = window;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
      context.duration = 0.08;
      context.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.25 :0.46 :0.45 :0.94];
      context.allowsImplicitAnimation = YES;
      surface.frame = frame;
      surface.shadowImage.frame = NSInsetRect(surface.bounds, -10 * scale, -10 * scale);
      surface.material.alphaValue = 0;
      surface.shadowImage.alphaValue = 0;
      surface.pinnedMaterial.alphaValue = 1;
      surface.renderer.status = 0;
      [surface.renderer draw];
      [surface layoutSubtreeIfNeeded];
    } completionHandler:^{
      ZenFloatingSidebarSurface *current = weakSurface;
      NSWindow *owner = weakWindow;
      if (!current || !owner || stopped || current.transitionGeneration != generation ||
          objc_getAssociatedObject(owner, &floatingSidebarKey) != current) return;
      ZenThemeSurface *parent = objc_getAssociatedObject(owner, &surfaceKey);
      if (parent.renderer.ticket != parentTicket || parent.renderer.index != current.renderer.index) {
        ClearFloatingSidebar(owner);
        return;
      }
      current.transitionState = 1;
      [current layoutSubtreeIfNeeded];
      current.renderer.tracksWindowCoordinates = NO;
    }];
    return 0;
  } @catch (NSException *exception) { ClearFloatingSidebar(window); return 4; }
}

API int zen_sidebar_transition_status(uint64_t handle, uint32_t parentTicket, uint32_t ticket) {
  int status = zen_sidebar_surface_status(handle, parentTicket, ticket);
  if (status < 0) return -1;
  ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(FindWindow(handle), &floatingSidebarKey);
  if (surface.transitionTicket != ticket || surface.transitionState < 0 || surface.transitionKind != 1) return -1;
  return surface.transitionState == 1 && status == 1 ? 1 : 0;
}

// The sidebar's rows live in a transparent Gecko popup above the material.
// Attached, that popup's content is offset natively and slides with the
// material. sublayerTransform is used because AppKit owns the view layer's own
// geometry, and Gecko only ever commits to the layers below it. The popup's
// window clips whatever is offset past the owning window's edge.
@interface ZenSidebarControls : NSObject
@property(weak) NSWindow *popup;
@property CALayer *layer;
@property CGFloat offset;
@property NSArray *drawnBefore;
@end
@implementation ZenSidebarControls
@end

// Gecko presents by giving its layers another surface. Compare identities
// only; the surfaces themselves are never read.
static void CollectContents(CALayer *layer, NSMutableArray *contents) {
  if (layer.contents) [contents addObject:[NSValue valueWithPointer:(__bridge const void *)layer.contents]];
  for (CALayer *child in layer.sublayers) CollectContents(child, contents);
}
static NSArray *PresentedContents(CALayer *layer) {
  NSMutableArray *contents = [NSMutableArray array];
  CollectContents(layer, contents);
  return contents;
}

static void DetachSidebarControls(NSWindow *window) {
  ZenSidebarControls *controls = objc_getAssociatedObject(window, &sidebarControlsKey);
  if (!controls) return;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  [controls.layer removeAnimationForKey:@"zen-sidebar-slide"];
  controls.layer.sublayerTransform = CATransform3DIdentity;
  [CATransaction commit];
  objc_setAssociatedObject(window, &sidebarControlsKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

API int zen_sidebar_controls_version(void) { return 1; }
API int zen_sidebar_controls_detach(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  if (!window) return 1;
  DetachSidebarControls(window);
  return 0;
}
// 1 once Gecko has presented the popup again since it was attached.
API int zen_sidebar_controls_drawn(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  ZenSidebarControls *controls = window ? objc_getAssociatedObject(window, &sidebarControlsKey) : nil;
  if (!controls) return -1;
  return ![PresentedContents(controls.layer) isEqualToArray:controls.drawnBefore];
}
// Docking hands the sidebar back to the main window, which draws it some frames
// after the popup and its material are gone. Hold their last frame above the
// main window's content until then. The copied layers retain the presented
// surfaces, so Gecko cannot recycle them; nothing is read back or redrawn.
@interface ZenSidebarHold : NSView
@property NSView *surface;
@property NSArray *drawnBefore;
@end
@implementation ZenSidebarHold
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
@end

static CALayer *CopyPresentedLayer(CALayer *layer) {
  CALayer *copy = [CALayer layer];
  copy.anchorPoint = layer.anchorPoint;
  copy.bounds = layer.bounds;
  copy.position = layer.position;
  copy.transform = layer.transform;
  copy.sublayerTransform = layer.sublayerTransform;
  copy.geometryFlipped = layer.geometryFlipped;
  copy.masksToBounds = layer.masksToBounds;
  copy.cornerRadius = layer.cornerRadius;
  copy.opacity = layer.opacity;
  copy.hidden = layer.hidden;
  copy.zPosition = layer.zPosition;
  copy.backgroundColor = layer.backgroundColor;
  copy.contents = layer.contents;
  copy.contentsRect = layer.contentsRect;
  copy.contentsCenter = layer.contentsCenter;
  copy.contentsScale = layer.contentsScale;
  copy.contentsGravity = layer.contentsGravity;
  copy.minificationFilter = layer.minificationFilter;
  copy.magnificationFilter = layer.magnificationFilter;
  for (CALayer *child in layer.sublayers) [copy addSublayer:CopyPresentedLayer(child)];
  return copy;
}
static NSArray *MainContents(NSView *chrome) {
  NSMutableArray *contents = [NSMutableArray array];
  if (chrome.layer.contents)
    [contents addObject:[NSValue valueWithPointer:(__bridge const void *)chrome.layer.contents]];
  for (CALayer *child in chrome.layer.sublayers) {
    BOOL ours = NO;
    for (NSView *view in chrome.subviews) ours |= view.layer == child;
    if (!ours) CollectContents(child, contents);
  }
  return contents;
}
static void EndSidebarHold(NSWindow *window) {
  ZenSidebarHold *hold = objc_getAssociatedObject(window, &sidebarHoldKey);
  if (!hold) return;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  [hold.surface removeFromSuperview];
  [hold removeFromSuperview];
  [CATransaction commit];
  objc_setAssociatedObject(window, &sidebarHoldKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

API int zen_sidebar_hold_version(void) { return 1; }
API int zen_sidebar_hold_end(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  if (!window) return 1;
  EndSidebarHold(window);
  return 0;
}
// 1 once the main window presented something new since the hold began.
API int zen_sidebar_hold_drawn(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  ZenSidebarHold *hold = window ? objc_getAssociatedObject(window, &sidebarHoldKey) : nil;
  if (!hold) return -1;
  return ![MainContents(SidebarChrome(window)) isEqualToArray:hold.drawnBefore];
}
// Takes over the visible material: a following surface_clear leaves it to
// hold_end, and a new surface can be applied meanwhile.
API int zen_sidebar_hold_start(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  NSView *chrome = window ? SidebarChrome(window) : nil;
  ZenFloatingSidebarSurface *surface = window ? objc_getAssociatedObject(window, &floatingSidebarKey) : nil;
  ZenSidebarControls *controls = window ? objc_getAssociatedObject(window, &sidebarControlsKey) : nil;
  NSWindow *popup = controls.popup;
  if (!chrome || surface.superview != chrome || surface.alphaValue != 1 || surface.renderer.status != 1 ||
      !popup.visible || popup.contentView.layer != controls.layer || controls.offset != 0) return 1;
  EndSidebarHold(window);
  const NSRect frame = [chrome convertRect:[window convertRectFromScreen:
    [popup convertRectToScreen:[popup.contentView convertRect:popup.contentView.bounds toView:nil]]] fromView:nil];
  ZenSidebarHold *hold = [[ZenSidebarHold alloc] initWithFrame:frame];
  hold.surface = surface;
  hold.drawnBefore = MainContents(chrome);
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  hold.wantsLayer = YES;
  [chrome addSubview:hold positioned:NSWindowAbove relativeTo:surface];
  CALayer *copy = CopyPresentedLayer(controls.layer);
  [hold.layer addSublayer:copy];
  copy.anchorPoint = CGPointMake(.5, .5);
  copy.position = CGPointMake(NSMidX(hold.layer.bounds), NSMidY(hold.layer.bounds));
  // Both trees must end up drawing the same way up.
  if (copy.contentsAreFlipped != controls.layer.contentsAreFlipped) copy.geometryFlipped = !copy.geometryFlipped;
  [CATransaction commit];
  ++surface.transitionGeneration;
  surface.renderer.disposed = YES;
  surface.renderer.delegate = nil;
  objc_setAssociatedObject(window, &floatingSidebarKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  objc_setAssociatedObject(window, &sidebarHoldKey, hold, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return 0;
}

// The rectangle is the sidebar's visible one, as for the surface. The popup is
// found from it, never from a caller-supplied pointer: it spans the same rows
// and reaches from the sidebar's inner edge to the window edge.
API int zen_sidebar_controls_attach(uint64_t handle, int hidden, int right,
    double x, double y, double width, double height, double viewportWidth, double viewportHeight) {
  NSWindow *window = FindWindow(handle);
  NSView *chrome = window ? SidebarChrome(window) : nil;
  if (!chrome || (hidden != 0 && hidden != 1) || (right != 0 && right != 1)) return 1;
  NSRect frame;
  vector_float4 coordinates;
  CGFloat scale;
  if (x < 0 || y < 0 || x + width > viewportWidth || y + height > viewportHeight ||
      !SidebarGeometry(window, chrome, right ? x : 0, y, right ? viewportWidth - x : x + width, height,
        viewportWidth, viewportHeight, &frame, &coordinates, &scale)) return 3;
  const NSRect screen = [window convertRectToScreen:[chrome convertRect:frame toView:nil]];
  NSWindow *popup = nil;
  for (NSWindow *candidate in window.childWindows) {
    if (!candidate.visible || ![NSStringFromClass(candidate.class) isEqualToString:@"PopupWindow"]) continue;
    const NSRect other = candidate.frame;
    if (fabs(NSMinX(other) - NSMinX(screen)) > 1.5 || fabs(NSMinY(other) - NSMinY(screen)) > 1.5 ||
        fabs(NSMaxX(other) - NSMaxX(screen)) > 1.5 || fabs(NSMaxY(other) - NSMaxY(screen)) > 1.5) continue;
    if (popup) return 4;
    popup = candidate;
  }
  CALayer *layer = popup.contentView.layer;
  if (!layer) return 4;
  ZenSidebarControls *controls = objc_getAssociatedObject(window, &sidebarControlsKey);
  if (controls && controls.layer != layer) { DetachSidebarControls(window); controls = nil; }
  if (!controls) {
    controls = [ZenSidebarControls new];
    controls.popup = popup;
    controls.layer = layer;
    objc_setAssociatedObject(window, &sidebarControlsKey, controls, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  controls.drawnBefore = PresentedContents(layer);
  controls.offset = hidden ? (right ? viewportWidth + 10 - x : -width - 10 - x) * scale : 0;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  [layer removeAnimationForKey:@"zen-sidebar-slide"];
  layer.sublayerTransform = CATransform3DMakeTranslation(controls.offset, 0, 0);
  [CATransaction commit];
  return 0;
}

// Slide one prepared floating surface, and the attached controls with it,
// without changing any material opacity. The supplied rectangle is the visible
// destination, never an arbitrary offscreen frame.
API int zen_sidebar_slide_start(uint64_t handle, uint32_t parentTicket, uint32_t ticket,
    int reveal, int right, double x, double y, double width, double height,
    double viewportWidth, double viewportHeight) {
  if ((reveal != 0 && reveal != 1) || (right != 0 && right != 1) ||
      zen_sidebar_surface_status(handle, parentTicket, ticket) != 1) return 1;
  NSWindow *window = FindWindow(handle);
  ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(window, &floatingSidebarKey);
  if ((surface.transitionState >= 0 && surface.transitionKind != 2) ||
      (!reveal && surface.alphaValue != 1)) return 1;
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return 2;
  ZenSidebarControls *controls = objc_getAssociatedObject(window, &sidebarControlsKey);
  if (controls && (!controls.popup.visible || controls.popup.parentWindow != window ||
      controls.popup.contentView.layer != controls.layer)) return 5;
  NSRect visible;
  vector_float4 coordinates;
  CGFloat scale;
  if (x < 0 || y < 0 || x + width > viewportWidth || y + height > viewportHeight ||
      !SidebarGeometry(window, SidebarChrome(window), x, y, width, height,
      viewportWidth, viewportHeight, &visible, &coordinates, &scale) || scale != surface.scale ||
      !NSEqualSizes(visible.size, surface.frame.size) ||
      !simd_equal(coordinates, surface.renderer.renderCoordinates)) return 3;
  @try {
    // Replacement slides begin at the currently displayed position. Read it
    // before cancelling the old transaction, whose model is already at its end.
    const BOOL reversing = surface.transitionKind == 2 && surface.transitionState == 0;
    CALayer *presentation = reversing ? surface.layer.presentationLayer : nil;
    const NSRect interrupted = presentation ? presentation.frame : surface.frame;
    [surface cancelTransition];
    const uint64_t generation = surface.transitionGeneration;
    surface.transitionTicket = ticket;
    surface.transitionState = 0;
    surface.transitionKind = 2;
    // Arc parks the hidden frame ten points beyond the window edge, keeping
    // its shadow out of view. The visible frame is inset five points.
    NSRect hidden = visible;
    hidden.origin.x += (right ? viewportWidth + 10 - x : -width - 10 - x) * scale;
    const CGFloat start = (reversing ? interrupted : (reveal ? hidden : visible)).origin.x;
    const NSRect end = reveal ? visible : hidden;
    surface.alphaValue = 1;
    // One spring moves the material and the controls. Both are explicit layer
    // animations with one begin time, so the window server evaluates them for
    // the same frame: a busy browser cannot separate the rows from the frame
    // behind them, or stall either one part-way.
    CASpringAnimation *spring = SidebarSlideSpring();
    spring.beginTime = CACurrentMediaTime();
    spring.fillMode = kCAFillModeBackwards;
    CASpringAnimation *controlsSpring = [spring copy];
    __weak ZenFloatingSidebarSurface *weakSurface = surface;
    __weak NSWindow *weakWindow = window;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [CATransaction setCompletionBlock:^{
      ZenFloatingSidebarSurface *current = weakSurface;
      NSWindow *owner = weakWindow;
      if (!current || !owner || stopped || current.transitionGeneration != generation ||
          objc_getAssociatedObject(owner, &floatingSidebarKey) != current) return;
      ZenThemeSurface *parent = objc_getAssociatedObject(owner, &surfaceKey);
      if (parent.renderer.ticket != parentTicket || parent.renderer.index != current.renderer.index) {
        ClearFloatingSidebar(owner); return;
      }
      current.transitionState = 1;
    }];
    surface.frame = end;
    const CGFloat position = surface.layer.position.x;
    spring.keyPath = @"position.x";
    spring.fromValue = @(position + start - end.origin.x);
    spring.toValue = @(position);
    [surface.layer addAnimation:spring forKey:@"zen-sidebar-slide"];
    if (controls) {
      controls.offset = end.origin.x - visible.origin.x;
      controlsSpring.keyPath = @"sublayerTransform.translation.x";
      controlsSpring.fromValue = @(start - visible.origin.x);
      controlsSpring.toValue = @(controls.offset);
      controls.layer.sublayerTransform = CATransform3DMakeTranslation(controls.offset, 0, 0);
      [controls.layer addAnimation:controlsSpring forKey:@"zen-sidebar-slide"];
    }
    [CATransaction commit];
    return 0;
  } @catch (NSException *exception) { ClearFloatingSidebar(window); return 4; }
}

API int zen_sidebar_slide_status(uint64_t handle, uint32_t parentTicket, uint32_t ticket) {
  int status = zen_sidebar_surface_status(handle, parentTicket, ticket);
  if (status < 0) return -1;
  ZenFloatingSidebarSurface *surface = objc_getAssociatedObject(FindWindow(handle), &floatingSidebarKey);
  if (surface.transitionTicket != ticket || surface.transitionState < 0 || surface.transitionKind != 2) return -1;
  return surface.transitionState == 1 && status == 1 ? 1 : 0;
}

API int zen_sidebar_surface_clear(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  if (!window) return 1;
  ClearFloatingSidebar(window);
  return 0;
}

API uint64_t zen_sidebar_surface_frames(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  ZenFloatingSidebarSurface *surface = window ? objc_getAssociatedObject(window, &floatingSidebarKey) : nil;
  return surface.renderer.frames;
}

API int zen_little_panel_version(void) { return 1; }
// Optional extension. Geometry is in CSS pixels, relative to the full chrome
// viewport. The native surface supplies the CSS-to-AppKit scale and clipping.
API int zen_little_shadow_sync(uint64_t handle, uint32_t ticket, double x, double y,
    double width, double height, double radius, double viewportWidth, double viewportHeight) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  if (!surface || surface.renderer.disposed || surface.renderer.ticket != ticket ||
      surface.superview != window.contentView) return 1;
  @try {
    // Zero extent is the explicit clear request, also valid while a drawable
    // is temporarily unavailable. Clearing cannot create a native view.
    if (width == 0 && height == 0) {
      [surface.littleShadow removeFromSuperview]; surface.littleShadow = nil; return 0;
    }
    if (surface.renderer.index != resources.littleIndex || surface.renderer.status != 1 ||
        ![resources.materials[surface.renderer.index] isEqual:@"dark"] ||
        surface.alphaValue != 1 ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) return 2;
    if (!isfinite(x) || !isfinite(y) || !isfinite(width) || !isfinite(height) ||
        !isfinite(radius) || !isfinite(viewportWidth) || !isfinite(viewportHeight) ||
        x < 0 || y < 0 || width <= 0 || height <= 0 || radius < 0 || radius > 32 ||
        viewportWidth <= 0 || viewportHeight <= 0 || viewportWidth > 32768 || viewportHeight > 32768 ||
        x + width > viewportWidth + 1 || y + height > viewportHeight + 1) return 3;
    NSRect bounds = surface.bounds;
    CGFloat sx = bounds.size.width / viewportWidth, sy = bounds.size.height / viewportHeight;
    if (!isfinite(sx) || !isfinite(sy) || sx <= 0 || sy <= 0 || fabs(sx-sy) > 0.01) return 3;
    NSRect rect = NSMakeRect(x*sx, bounds.size.height-(y+height)*sy, width*sx, height*sy);
    CGFloat corner = radius*sx;
    ZenLittleShadowView *view = surface.littleShadow;
    if (!view) {
      view = [[ZenLittleShadowView alloc] initWithFrame:bounds];
      surface.littleShadow = view;
      view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      [surface addSubview:view positioned:NSWindowAbove relativeTo:surface.renderer];
    }
    CGFloat scale = window.backingScaleFactor;
    if (NSEqualRects(view.panelRect, rect) && view.panelRadius == corner &&
        view.shadowLayer.contentsScale == scale) return 0;
    [CATransaction begin]; [CATransaction setDisableActions:YES];
    view.panelRect = rect; view.panelRadius = corner;
    view.shadowLayer.frame = rect;
    view.shadowLayer.contentsScale = scale;
    view.panelMaterial.frame = rect;
    view.panelDecoration.frame = rect;
    view.panelMaterial.layer.cornerRadius = corner;
    NSRect local = NSMakeRect(0, 0, rect.size.width, rect.size.height);
    view.panelWash.frame = local;
    view.panelWash.cornerRadius = corner;
    view.outerBorder.frame = local;
    view.outerBorder.cornerRadius = corner;
    view.outerBorder.borderWidth = 1 / scale;
    view.innerBorder.frame = NSInsetRect(local, 1 / scale, 1 / scale);
    view.innerBorder.cornerRadius = MAX(0, corner - 1);
    view.innerBorder.borderWidth = 1;
    for (CALayer *layer in @[view.panelWash, view.outerBorder, view.innerBorder]) layer.contentsScale = scale;
    CGPathRef path = CGPathCreateWithRoundedRect(view.shadowLayer.bounds, corner, corner, NULL);
    view.shadowLayer.shadowPath = path;
    CGPathRelease(path);
    [CATransaction commit];
    ++view.updates;
    return 0;
  } @catch (NSException *exception) {
    [surface.littleShadow removeFromSuperview]; surface.littleShadow = nil; return 4;
  }
}
// Read-only diagnostics for packaged lifecycle/idle tests; no timers or logs.
API int zen_little_shadow_geometry(uint64_t handle, double *values, int count) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  ZenLittleShadowView *view = surface.littleShadow;
  if (!view || !values || count != 9) return 1;
  NSRect rect = view.panelRect;
  values[0] = rect.origin.x; values[1] = surface.bounds.size.height-NSMaxY(rect);
  values[2] = rect.size.width; values[3] = rect.size.height; values[4] = view.panelRadius;
  values[5] = view.shadowLayer.shadowRadius; values[6] = -view.shadowLayer.shadowOffset.height;
  values[7] = view.shadowLayer.shadowOpacity; values[8] = view.updates;
  return 0;
}
// Native command fills retain their original color space. Gecko continues to
// own every text/control/hit target; these layers have no input or AX surface.
static void ClearCommandFills(ZenLittleShadowView *view) {
  if (!view) return;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  view.selectedFill.hidden = YES; view.hoverFill.hidden = YES; view.scopeFill.hidden = YES;
  if (view.fillRequest) ++view.fillUpdates;
  view.fillRequest = nil;
  [CATransaction commit];
}
static BOOL Numbers(id input, NSUInteger count) {
  if (![input isKindOfClass:NSArray.class] || [input count] != count) return NO;
  for (id value in input)
    if (![value isKindOfClass:NSNumber.class] || !isfinite([value doubleValue])) return NO;
  return YES;
}
static BOOL CommandRect(id input, NSRect *rect) {
  if (!Numbers(input, 4)) return NO;
  *rect = NSMakeRect([input[0] doubleValue], [input[1] doubleValue],
    [input[2] doubleValue], [input[3] doubleValue]);
  return fabs(rect->origin.x) <= 32768 && fabs(rect->origin.y) <= 32768 &&
    rect->size.width > 0 && rect->size.height > 0 &&
    rect->size.width <= 32768 && rect->size.height <= 32768;
}
static NSColor *CommandColor(id input) {
  if (![input isKindOfClass:NSDictionary.class] || !Numbers(input[@"rgba"], 4)) return nil;
  NSArray *rgba = input[@"rgba"];
  for (NSNumber *n in rgba) if (n.doubleValue < 0 || n.doubleValue > 1) return nil;
  CGFloat r = [rgba[0] doubleValue], g = [rgba[1] doubleValue],
    b = [rgba[2] doubleValue], a = [rgba[3] doubleValue];
  if ([input[@"space"] isEqual:@"display-p3"])
    return [NSColor colorWithDisplayP3Red:r green:g blue:b alpha:a];
  if ([input[@"space"] isEqual:@"srgb"])
    return [NSColor colorWithSRGBRed:r green:g blue:b alpha:a];
  return nil;
}

// A command popup has its own transparent Gecko compositor. Paint only its
// decorations below ChildView, keeping the existing editor, results and AX
// tree. This avoids clipping Display-P3 colors in the page's sRGB compositor.
@interface ZenCommandBackdrop : NSView
@property NSVisualEffectView *material;
@property NSView *decoration;
@property CALayer *outerBorder;
@property CALayer *innerBorder;
@property CALayer *shadowLayer;
@property NSView *shadowView;
@property CAShapeLayer *shadowMask;
@property NSRect panelRect;
@property CGFloat panelRadius;
- (void)updatePanel:(NSRect)rect radius:(CGFloat)radius scale:(CGFloat)scale;
@end
@implementation ZenCommandBackdrop
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
- (instancetype)initWithFrame:(NSRect)frame {
  if (!(self = [super initWithFrame:frame])) return nil;
  self.accessibilityHidden = YES;
  self.wantsLayer = YES;
  self.layer.masksToBounds = YES;
  self.shadowLayer = CALayer.layer;
  self.shadowLayer.shadowColor = NSColor.blackColor.CGColor;
  self.shadowLayer.shadowOpacity = .5;
  self.shadowLayer.shadowRadius = 48;
  self.shadowLayer.shadowOffset = CGSizeMake(0, -24);
  self.material = [[NSVisualEffectView alloc] initWithFrame:self.bounds];
  self.material.wantsLayer = YES;
  self.material.layer.masksToBounds = YES;
  self.material.material = NSVisualEffectMaterialPopover;
  self.material.blendingMode = NSVisualEffectBlendingModeWithinWindow;
  self.material.state = NSVisualEffectStateFollowsWindowActiveState;
  self.material.emphasized = NO;
  self.material.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
  [self addSubview:self.material];
  self.decoration = [[NSView alloc] initWithFrame:self.bounds];
  self.decoration.wantsLayer = YES;
  self.decoration.layer.masksToBounds = YES;
  self.decoration.layer.backgroundColor =
    [NSColor colorWithSRGBRed:.065 green:.065 blue:.065 alpha:.7].CGColor;
  self.outerBorder = CALayer.layer;
  self.outerBorder.borderColor = [NSColor.blackColor colorWithAlphaComponent:.9].CGColor;
  self.innerBorder = CALayer.layer;
  self.innerBorder.borderColor = [NSColor.whiteColor colorWithAlphaComponent:.23].CGColor;
  for (CALayer *border in @[self.outerBorder, self.innerBorder]) {
    border.cornerCurve = kCACornerCurveContinuous;
    [self.decoration.layer addSublayer:border];
  }
  [self addSubview:self.decoration];
  self.shadowView = [[NSView alloc] initWithFrame:self.bounds];
  self.shadowView.wantsLayer = YES;
  [self.shadowView.layer addSublayer:self.shadowLayer];
  self.shadowMask = CAShapeLayer.layer;
  self.shadowMask.fillRule = kCAFillRuleEvenOdd;
  self.shadowView.layer.mask = self.shadowMask;
  [self addSubview:self.shadowView];
  return self;
}
- (void)updatePanel:(NSRect)rect radius:(CGFloat)radius scale:(CGFloat)scale {
  if (NSEqualRects(self.panelRect, rect) && self.panelRadius == radius &&
      self.shadowLayer.contentsScale == scale && NSEqualRects(self.shadowView.frame, self.bounds)) return;
  self.panelRect = rect; self.panelRadius = radius;
  self.material.frame = rect; self.decoration.frame = rect;
  self.material.layer.cornerRadius = radius;
  self.material.layer.cornerCurve = kCACornerCurveContinuous;
  self.decoration.layer.cornerRadius = radius;
  self.decoration.layer.cornerCurve = kCACornerCurveContinuous;
  NSRect local = NSMakeRect(0, 0, rect.size.width, rect.size.height);
  self.outerBorder.frame = local;
  self.outerBorder.cornerRadius = radius;
  self.outerBorder.borderWidth = 1 / scale;
  self.innerBorder.frame = NSInsetRect(local, 1 / scale, 1 / scale);
  self.innerBorder.cornerRadius = MAX(0, radius - 1);
  self.innerBorder.borderWidth = 1;
  for (CALayer *border in @[self.outerBorder, self.innerBorder]) border.contentsScale = scale;
  self.shadowLayer.frame = rect; self.shadowLayer.contentsScale = scale;
  CGPathRef path = CGPathCreateWithRoundedRect(self.shadowLayer.bounds, radius, radius, NULL);
  self.shadowLayer.shadowPath = path; CGPathRelease(path);
  self.shadowView.frame = self.bounds;
  self.shadowMask.frame = self.bounds;
  CGMutablePathRef mask = CGPathCreateMutable();
  CGPathAddRect(mask, NULL, self.bounds);
  CGPathAddRoundedRect(mask, NULL, rect, radius, radius);
  self.shadowMask.path = mask; CGPathRelease(mask);
}
@end

extern void *zen_command_splash_create(const void *, double, double) __attribute__((weak_import));

// The reference uses a spring with response .7 / damping .9, then overrides
// its duration to .1 and autoreverses a .95 scale around the panel's center.
static void BounceCommandLayer(CALayer *layer, NSPoint center, CATransform3D from) {
  if (!layer || layer.bounds.size.width <= 0 || layer.bounds.size.height <= 0) return;
  CGRect frame = layer.frame;
  layer.anchorPoint = CGPointMake((center.x-layer.bounds.origin.x)/layer.bounds.size.width,
    (center.y-layer.bounds.origin.y)/layer.bounds.size.height);
  layer.frame = frame;
  CASpringAnimation *bounce = [CASpringAnimation animationWithKeyPath:@"transform"];
  bounce.mass = 1; bounce.stiffness = pow(2*M_PI/.7, 2);
  bounce.damping = .9*4*M_PI/.7;
  bounce.fromValue = [NSValue valueWithCATransform3D:from];
  bounce.toValue = [NSValue valueWithCATransform3D:CATransform3DMakeScale(.95, .95, 1)];
  bounce.duration = .1; bounce.autoreverses = YES; bounce.repeatCount = 1;
  bounce.fillMode = kCAFillModeBoth;
  [layer addAnimation:bounce forKey:@"zen_commandBarBounce"];
}

@interface ZenCommandPopupSurface : NSView
@property CALayer *bodyFill;
@property CALayer *rowsClip;
@property CALayer *selectedFill;
@property CALayer *hoverFill;
@property CALayer *scopeFill;
@property NSDictionary *request;
@property CGFloat scale;
@property NSUInteger updates;
@property ZenCommandBackdrop *backdrop;
@property BOOL overridesPopupShadow;
@property BOOL popupShadow;
@property NSView *splash;
@property uint64_t flashToken;
@property uint64_t bounceToken;
@property CGPoint popupAnchor;
@property BOOL overridesPopupAnchor;
@end
@implementation ZenCommandPopupSurface
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)isAccessibilityElement { return NO; }
- (NSArray *)accessibilityChildren { return @[]; }
- (instancetype)initWithFrame:(NSRect)frame {
  if (!(self = [super initWithFrame:frame])) return nil;
  self.wantsLayer = YES;
  self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.layer.masksToBounds = YES;
  self.bodyFill = CALayer.layer;
  self.rowsClip = CALayer.layer;
  self.rowsClip.masksToBounds = YES;
  self.selectedFill = CALayer.layer;
  self.hoverFill = CALayer.layer;
  self.scopeFill = CALayer.layer;
  // Match the CSS outline at the body edge and Arc's continuous result
  // and scope layers (shared with the existing Little command surface).
  self.bodyFill.cornerCurve = kCACornerCurveCircular;
  for (CALayer *layer in @[self.selectedFill, self.hoverFill, self.scopeFill])
    layer.cornerCurve = kCACornerCurveContinuous;
  [self.layer addSublayer:self.bodyFill];
  [self.layer addSublayer:self.rowsClip];
  [self.rowsClip addSublayer:self.hoverFill];
  [self.rowsClip addSublayer:self.selectedFill];
  [self.layer addSublayer:self.scopeFill];
  self.scopeFill.shadowOpacity = 1;
  return self;
}
@end
static char commandPopupKey;
static void ClearCommandPopup(NSWindow *window) {
  ZenCommandPopupSurface *view = objc_getAssociatedObject(window, &commandPopupKey);
  if (view.overridesPopupShadow) view.window.hasShadow = view.popupShadow;
  [view.splash removeFromSuperview];
  [view.superview.layer removeAnimationForKey:@"zen_commandBarBounce"];
  [view.backdrop.layer removeAnimationForKey:@"zen_commandBarBounce"];
  if (view.overridesPopupAnchor) {
    CGRect frame = view.superview.layer.frame;
    view.superview.layer.anchorPoint = view.popupAnchor;
    view.superview.layer.frame = frame;
  }
  [view.backdrop removeFromSuperview];
  [view removeFromSuperview];
  objc_setAssociatedObject(window, &commandPopupKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
API int zen_command_popup_version(void) { return 1; }
API int zen_command_popup_material_version(void) { return 1; }
API int zen_command_popup_border_version(void) { return 1; }
API int zen_command_popup_splash_version(void) { return zen_command_splash_create ? 1 : 0; }
API int zen_command_popup_transition_version(void) { return 1; }
API int zen_command_popup_clear(uint64_t handle) {
  NSWindow *owner = FindWindow(handle);
  if (!owner) return 1;
  ClearCommandPopup(owner); return 0;
}
API int zen_command_popup_sync(uint64_t handle, const char *json) {
  NSWindow *owner = FindWindow(handle);
  if (!owner || !owner.visible || !json) return 1;
  @try {
    NSUInteger length = strnlen(json, 4097);
    id request = length <= 4096 ? [NSJSONSerialization JSONObjectWithData:
      [NSData dataWithBytes:json length:length] options:0 error:NULL] : nil;
    NSRect popupRect, clip;
    if (![request isKindOfClass:NSDictionary.class] ||
        !CommandRect(request[@"popup"], &popupRect) || !CommandRect(request[@"clip"], &clip)) {
      ClearCommandPopup(owner); return 2;
    }
    NSArray *keys = @[@"background", @"selected", @"hover", @"pill"];
    NSRect rects[4]; CGFloat radii[4]; NSColor *colors[4] = {nil, nil, nil, nil};
    for (NSUInteger i = 0; i < 4; ++i) {
      id item = request[keys[i]];
      if (i && (!item || item == NSNull.null)) continue;
      if (![item isKindOfClass:NSDictionary.class] || !CommandRect(item[@"rect"], &rects[i]) ||
          !(colors[i] = CommandColor(item[@"color"])) ||
          ![item[@"radius"] isKindOfClass:NSNumber.class] ||
          !isfinite(radii[i] = [item[@"radius"] doubleValue]) || radii[i] < 0 || radii[i] > 1024) {
        ClearCommandPopup(owner); return 2;
      }
    }
    for (NSString *key in @[@"flash", @"bounce"]) {
      id tokenValue = request[key];
      if (tokenValue && (![tokenValue isKindOfClass:NSNumber.class] ||
          !isfinite([tokenValue doubleValue]) || [tokenValue doubleValue] < 0 ||
          [tokenValue doubleValue] > 9007199254740991.0 ||
          floor([tokenValue doubleValue]) != [tokenValue doubleValue])) {
        ClearCommandPopup(owner); return 2;
      }
    }
    uint64_t flashToken = [request[@"flash"] unsignedLongLongValue];
    // Older callers couple the spring to their entry flash. New callers also
    // send a separate token for scope exit, which has no colored splash.
    uint64_t bounceToken = [(request[@"bounce"] ?: request[@"flash"]) unsignedLongLongValue];
    BOOL reduceMotion = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    BOOL flashAllowed = zen_command_splash_create && colors[3] && flashToken &&
      !reduceMotion;
    BOOL material = [request[@"material"] isEqual:@"popover"];
    if ((!material && colors[0].alphaComponent != 1) ||
        (material && NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency) ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) {
      ClearCommandPopup(owner); return 3;
    }
    NSWindow *popup = nil;
    CGFloat screenTop = NSMaxY(NSScreen.screens.firstObject.frame);
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || window.parentWindow != owner ||
          ![NSStringFromClass(window.class) isEqualToString:@"PopupWindow"]) continue;
      NSRect frame = window.frame;
      if (fabs(frame.origin.x - popupRect.origin.x) > 1 ||
          fabs(screenTop - NSMaxY(frame) - popupRect.origin.y) > 1 ||
          fabs(frame.size.width - popupRect.size.width) > 1 ||
          fabs(frame.size.height - popupRect.size.height) > 1) continue;
      if (popup) { ClearCommandPopup(owner); return 4; }
      popup = window;
    }
    NSView *content = popup.contentView, *child = nil;
    for (NSView *candidate in content.subviews)
      if ([NSStringFromClass(candidate.class) isEqualToString:@"ChildView"]) {
        if (child) { ClearCommandPopup(owner); return 4; }
        child = candidate;
      }
    if (!child) { ClearCommandPopup(owner); return 4; }
    NSView *ownerChild = nil;
    NSRect backdropRect = NSZeroRect;
    if (material || flashAllowed) {
      // Sample the page above its compositor inside ChildView. A popup-local
      // effect cannot see the parent window's remote page pixels.
      for (NSView *candidate in owner.contentView.subviews)
        if ([NSStringFromClass(candidate.class) isEqualToString:@"ChildView"]) {
          if (ownerChild) { ClearCommandPopup(owner); return 4; }
          ownerChild = candidate;
        }
      NSRect body = NSMakeRect(rects[0].origin.x, content.bounds.size.height-NSMaxY(rects[0]),
        rects[0].size.width, rects[0].size.height);
      NSRect screen = [popup convertRectToScreen:[content convertRect:body toView:nil]];
      backdropRect = [owner.contentView convertRect:[owner convertRectFromScreen:screen] fromView:nil];
      if (!ownerChild || !NSContainsRect(owner.contentView.bounds, backdropRect)) {
        ClearCommandPopup(owner); return 4;
      }
      backdropRect = [ownerChild convertRect:backdropRect fromView:owner.contentView];
    }
    ZenCommandPopupSurface *view = objc_getAssociatedObject(owner, &commandPopupKey);
    if (view.superview != content) { ClearCommandPopup(owner); view = nil; }
    if (!view) {
      view = [[ZenCommandPopupSurface alloc] initWithFrame:content.bounds];
      [content addSubview:view positioned:NSWindowBelow relativeTo:child];
      objc_setAssociatedObject(owner, &commandPopupKey, view, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    if ([view.request isEqual:request] && view.scale == popup.backingScaleFactor &&
        (!material || (view.backdrop.superview == ownerChild &&
          NSEqualRects(view.backdrop.frame, ownerChild.bounds) &&
          NSEqualRects(view.backdrop.panelRect,
            [view.backdrop convertRect:backdropRect fromView:ownerChild])))) return 0;
    BOOL shapeChanged = ![view.request[@"background"] isEqual:request[@"background"]];
    const CGFloat height = content.bounds.size.height;
    [CATransaction begin]; [CATransaction setDisableActions:YES];
    if (material) {
      if (!view.backdrop || view.backdrop.superview != ownerChild) {
        [view.backdrop removeFromSuperview];
        view.backdrop = [[ZenCommandBackdrop alloc] initWithFrame:ownerChild.bounds];
        [ownerChild addSubview:view.backdrop positioned:NSWindowAbove relativeTo:nil];
      }
      view.backdrop.frame = ownerChild.bounds;
      [view.backdrop updatePanel:[view.backdrop convertRect:backdropRect fromView:ownerChild]
        radius:radii[0] scale:popup.backingScaleFactor];
      if (!view.overridesPopupShadow) {
        view.popupShadow = popup.hasShadow; view.overridesPopupShadow = YES;
        popup.hasShadow = NO;
      }
    } else {
      [view.backdrop removeFromSuperview]; view.backdrop = nil;
      if (view.overridesPopupShadow) {
        popup.hasShadow = view.popupShadow; view.overridesPopupShadow = NO;
      }
    }
    view.rowsClip.frame = NSMakeRect(clip.origin.x, height-NSMaxY(clip), clip.size.width, clip.size.height);
    NSArray<CALayer *> *layers = @[view.bodyFill, view.selectedFill, view.hoverFill, view.scopeFill];
    for (NSUInteger i = 0; i < 4; ++i) {
      CALayer *layer = layers[i]; layer.hidden = colors[i] == nil || (i == 0 && material);
      if (!colors[i]) continue;
      NSRect rect = rects[i];
      NSPoint origin = (i == 1 || i == 2) ? view.rowsClip.frame.origin : NSZeroPoint;
      layer.frame = NSMakeRect(rect.origin.x-origin.x, height-NSMaxY(rect)-origin.y,
        rect.size.width, rect.size.height);
      layer.backgroundColor = colors[i].CGColor;
      layer.cornerRadius = radii[i];
      layer.contentsScale = popup.backingScaleFactor;
      if (i == 3) {
        layer.shadowRadius = 8;
        layer.shadowOffset = CGSizeMake(0, -1);
        layer.shadowColor = [colors[i] colorWithAlphaComponent:.3].CGColor;
        CGPathRef path = CGPathCreateWithRoundedRect(layer.bounds, radii[i], radii[i], NULL);
        layer.shadowPath = path; CGPathRelease(path);
      }
    }
    if (!flashAllowed) {
      [view.splash removeFromSuperview]; view.splash = nil;
    } else if (flashToken != view.flashToken) {
      [view.splash removeFromSuperview];
      view.splash = (__bridge_transfer NSView *)zen_command_splash_create(
        (__bridge const void *)colors[3], backdropRect.size.width, backdropRect.size.height);
      if (view.splash) {
        view.splash.frame = backdropRect;
        [ownerChild addSubview:view.splash positioned:view.backdrop ? NSWindowBelow : NSWindowAbove
          relativeTo:view.backdrop];
        __weak ZenCommandPopupSurface *weakView = view;
        __weak NSView *splash = view.splash;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.3*NSEC_PER_SEC)),
          dispatch_get_main_queue(), ^{
            ZenCommandPopupSurface *current = weakView;
            if (current.splash == splash) { [current.splash removeFromSuperview]; current.splash = nil; }
          });
      }
    }
    if (!bounceToken || reduceMotion) {
      [content.layer removeAnimationForKey:@"zen_commandBarBounce"];
      [view.backdrop.layer removeAnimationForKey:@"zen_commandBarBounce"];
      [view.splash.layer removeAnimationForKey:@"zen_commandBarBounce"];
    } else if (bounceToken != view.bounceToken) {
      content.wantsLayer = YES;
      CATransform3D from = content.layer.presentationLayer ?
        content.layer.presentationLayer.transform : CATransform3DIdentity;
      if (!view.overridesPopupAnchor) {
        view.popupAnchor = content.layer.anchorPoint; view.overridesPopupAnchor = YES;
      }
      BounceCommandLayer(content.layer, NSMakePoint(NSMidX(rects[0]), height-NSMidY(rects[0])), from);
      BounceCommandLayer(view.backdrop.layer, NSMakePoint(NSMidX(backdropRect), NSMidY(backdropRect)), from);
      // Arc inserts the flare inside the view whose layer springs. Our page
      // material and flare live beside the popup to sample the page, so they
      // must share its transform, including interrupted scope transitions.
      view.splash.wantsLayer = YES;
      BounceCommandLayer(view.splash.layer,
        NSMakePoint(NSMidX(view.splash.bounds), NSMidY(view.splash.bounds)), from);
    }
    if (view.splash && ownerChild) view.splash.frame = backdropRect;
    view.flashToken = flashToken;
    view.bounceToken = bounceToken;
    view.request = request; view.scale = popup.backingScaleFactor; ++view.updates;
    [CATransaction commit];
    if (shapeChanged) [popup invalidateShadow];
    return 0;
  } @catch (NSException *exception) { ClearCommandPopup(owner); return 5; }
}

// Scope palettes adjust HSL lightness in the input's color space before the
// final extended-sRGB conversion. Converting P3 to sRGB first changes both
// the step count and the resulting selection color.
static BOOL SelectionComponents(NSColor *color, CGFloat rgba[4]) {
  NSColor *components = [NSColor colorWithCGColor:color.CGColor];
  if (!components || components.type != NSColorTypeComponentBased) return NO;
  [components getRed:&rgba[0] green:&rgba[1] blue:&rgba[2] alpha:&rgba[3]];
  for (int i = 0; i < 4; i++) if (!isfinite(rgba[i])) return NO;
  return YES;
}
static double SelectionLuminance(const CGFloat rgb[4]) {
  const double weights[3] = {0.2126, 0.7152, 0.0722};
  double result = 0;
  for (int i = 0; i < 3; i++) {
    double v = rgb[i];
    result += weights[i] * (v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4));
  }
  return result;
}
static double SelectionHue(double p, double q, double t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1.0 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3) return p + (q - p) * (2.0 / 3 - t) * 6;
  return p;
}
static NSColor *SelectionForeground(NSColor *color, double low, double high) {
  CGFloat rgba[4];
  if (!SelectionComponents(color, rgba)) return nil;
  double initial = SelectionLuminance(rgba);
  int direction = initial < low ? 1 : initial > high ? -1 : 0;
  for (int step = 0; step <= 100; step++) {
    double luminance = SelectionLuminance(rgba);
    if (!direction || (direction > 0 ? luminance >= low : luminance <= high))
      return [color colorUsingColorSpace:NSColorSpace.extendedSRGBColorSpace];
    double r = rgba[0], g = rgba[1], b = rgba[2];
    double lo = fmin(r, fmin(g, b)), hi = fmax(r, fmax(g, b));
    double lightness = (lo + hi) / 2, hue = 0, saturation = 0, delta = hi - lo;
    if (delta != 0) {
      saturation = delta / (lightness > 0.5 ? 2 - hi - lo : hi + lo);
      hue = (hi == r ? (g - b) / delta + (g < b ? 6 : 0) :
             hi == g ? (b - r) / delta + 2 : (r - g) / delta + 4) / 6;
    }
    lightness = fmax(0, fmin(1, lightness + direction * 0.01));
    if (saturation == 0) {
      rgba[0] = rgba[1] = rgba[2] = lightness;
    } else {
      double q = lightness < 0.5 ? lightness * (1 + saturation) :
        lightness + saturation - lightness * saturation;
      double p = 2 * lightness - q;
      rgba[0] = SelectionHue(p, q, hue + 1.0 / 3);
      rgba[1] = SelectionHue(p, q, hue);
      rgba[2] = SelectionHue(p, q, hue - 1.0 / 3);
    }
    color = [NSColor colorWithColorSpace:color.colorSpace components:rgba count:4];
    if (!SelectionComponents(color, rgba)) return nil;
  }
  return nil;
}
API int zen_command_selection_palette_version(void) { return 1; }
API int zen_command_selection_palette(const char *json, double *out, uint32_t count) {
  if (![NSThread isMainThread] || stopped || !json || !out || count != 8) return 1;
  NSUInteger length = strnlen(json, 513);
  if (length > 512) return 1;
  @try {
    id input = [NSJSONSerialization JSONObjectWithData:
      [NSData dataWithBytes:json length:length] options:0 error:NULL];
    NSColor *color = CommandColor(input);
    if (!color) return 2;
    NSColor *light = SelectionForeground(color, 0.85, 0.95);
    NSColor *dark = SelectionForeground(color, 0, 0.1);
    CGFloat foreground[4], background[4];
    if (!light || !dark || !SelectionComponents(light, foreground) ||
        !SelectionComponents(dark, background)) return 3;
    double values[8];
    for (int i = 0; i < 3; i++) {
      values[i] = foreground[i] * 0.5; // Dark subtitle over black.
      values[i + 4] = background[i] * 0.4 + 0.6; // Light subtitle over white.
      if (!isfinite(values[i]) || !isfinite(values[i + 4])) return 3;
    }
    values[3] = values[7] = 1;
    memcpy(out, values, sizeof(values));
    return 0;
  } @catch (NSException *exception) { return 3; }
}
API int zen_little_fills_version(void) { return 1; }
API int zen_little_fills_sync(uint64_t handle, uint32_t ticket, const char *json) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  if (!surface || surface.renderer.disposed || surface.renderer.ticket != ticket ||
      surface.superview != window.contentView) return 1;
  ZenLittleShadowView *view = surface.littleShadow;
  if (!json) { ClearCommandFills(view); return 0; }
  if (!view || surface.renderer.index != resources.littleIndex || surface.renderer.status != 1 ||
      ![resources.materials[surface.renderer.index] isEqual:@"dark"] || surface.alphaValue != 1 ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) {
    ClearCommandFills(view); return 2;
  }
  @try {
    NSUInteger length = strnlen(json, 4097);
    id request = length <= 4096 ? [NSJSONSerialization JSONObjectWithData:
      [NSData dataWithBytes:json length:length] options:0 error:NULL] : nil;
    NSRect clip;
    if (![request isKindOfClass:NSDictionary.class] || !Numbers(request[@"viewport"], 2) ||
        !CommandRect(request[@"clip"], &clip)) { ClearCommandFills(view); return 3; }
    double width = [request[@"viewport"][0] doubleValue], height = [request[@"viewport"][1] doubleValue];
    if (width <= 0 || height <= 0 || width > 32768 || height > 32768 ||
        clip.origin.x < 0 || clip.origin.y < 0 || NSMaxX(clip) > width + 1 || NSMaxY(clip) > height + 1) {
      ClearCommandFills(view); return 3;
    }
    CGFloat sx = surface.bounds.size.width / width, sy = surface.bounds.size.height / height;
    if (!isfinite(sx) || !isfinite(sy) || sx <= 0 || sy <= 0 || fabs(sx-sy) > .01) {
      ClearCommandFills(view); return 3;
    }
    NSArray *keys = @[@"selected", @"hover", @"pill"];
    NSRect rects[3]; NSColor *colors[3] = {nil, nil, nil};
    for (NSUInteger i = 0; i < 3; ++i) {
      id item = request[keys[i]];
      if (!item || item == NSNull.null) continue;
      if (![item isKindOfClass:NSDictionary.class] || !CommandRect(item[@"rect"], &rects[i]) ||
          !(colors[i] = CommandColor(item[@"color"]))) { ClearCommandFills(view); return 3; }
      if (i == 2 && (rects[i].origin.x < 0 || rects[i].origin.y < 0 ||
          NSMaxX(rects[i]) > width + 1 || NSMaxY(rects[i]) > height + 1)) {
        ClearCommandFills(view); return 3;
      }
    }
    if ([view.fillRequest isEqual:request] && view.fillScale == window.backingScaleFactor) return 0;
    [CATransaction begin]; [CATransaction setDisableActions:YES];
    // The decoration origin is the inner panel's bottom-left, in the
    // full-window unflipped coordinate system. The scroll clip is separate
    // so a partially scrolled row retains its original corner geometry.
    NSRect panel = view.panelRect;
    view.rowsClip.frame = NSMakeRect(clip.origin.x*sx-panel.origin.x,
      surface.bounds.size.height-NSMaxY(clip)*sy-panel.origin.y, clip.size.width*sx, clip.size.height*sy);
    NSArray<CALayer *> *layers = @[view.selectedFill, view.hoverFill, view.scopeFill];
    for (NSUInteger i = 0; i < 3; ++i) {
      CALayer *layer = layers[i]; layer.hidden = colors[i] == nil;
      if (!colors[i]) continue;
      NSRect rect = rects[i];
      NSPoint origin = i == 2 ? panel.origin : NSMakePoint(clip.origin.x*sx, surface.bounds.size.height-NSMaxY(clip)*sy);
      layer.frame = NSMakeRect(rect.origin.x*sx-origin.x,
        surface.bounds.size.height-NSMaxY(rect)*sy-origin.y, rect.size.width*sx, rect.size.height*sy);
      layer.contentsScale = window.backingScaleFactor;
      layer.backgroundColor = colors[i].CGColor;
      layer.cornerRadius = i == 2 ? layer.bounds.size.height / 2 : 6*sx;
      if (i == 2) {
        layer.shadowRadius = 8*sx;
        layer.shadowOffset = CGSizeMake(0, -1*sy);
        layer.shadowColor = [colors[i] colorWithAlphaComponent:.3].CGColor;
        CGFloat radius = floor(rect.size.height / 2)*sx;
        CGPathRef path = CGPathCreateWithRoundedRect(layer.bounds, radius, radius, NULL);
        layer.shadowPath = path; CGPathRelease(path);
      }
    }
    view.fillRequest = request; view.fillScale = window.backingScaleFactor; ++view.fillUpdates;
    [CATransaction commit];
    return 0;
  } @catch (NSException *exception) { ClearCommandFills(view); return 4; }
}
// Actual layer colors/geometry, for package lifecycle and idle validation.
API int zen_little_fills_geometry(uint64_t handle, double *values, int count) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  ZenLittleShadowView *view = surface.littleShadow;
  if (!view || !values || count != 34) return 1;
  memset(values, 0, sizeof(double)*34); values[0] = view.fillUpdates;
  NSArray<CALayer *> *layers = @[view.selectedFill, view.hoverFill, view.scopeFill];
  for (NSUInteger i = 0; i < 3; ++i) {
    CALayer *layer = layers[i]; double *v = values+1+i*11;
    if (layer.hidden) continue;
    NSRect r = [layer convertRect:layer.bounds toLayer:view.layer];
    v[0] = 1; v[1] = r.origin.x; v[2] = surface.bounds.size.height-NSMaxY(r);
    v[3] = r.size.width; v[4] = r.size.height;
    const CGFloat *rgba = CGColorGetComponents(layer.backgroundColor);
    if (CGColorGetNumberOfComponents(layer.backgroundColor) == 4)
      for (int j = 0; j < 4; ++j) v[5+j] = rgba[j];
    CFStringRef name = CGColorSpaceGetName(CGColorGetColorSpace(layer.backgroundColor));
    v[9] = name && CFEqual(name, kCGColorSpaceDisplayP3) ? 1 : 0;
    v[10] = layer.cornerRadius;
  }
  return 0;
}

// Optional extension to the v1 theme ABI. Older installed libraries simply
// lack these exports; Gecko retains its DOM notification in that case.
API int zen_toast_show(uint64_t handle, int index, const char *json) {
  NSWindow *window = FindWindow(handle);
  if (!window || !json || !resources || index < 0 ||
      (NSUInteger)index >= resources.toastPalettes.count) return 1;
  @try {
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) {
      ZenCloseCopyToast(window); return 2;
    }
    NSUInteger length = strnlen(json, 32769);
    if (length > 32768) return 3;
    NSData *data = [NSData dataWithBytes:json length:length];
    id request = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    id palette = resources.toastPalettes[index];
    if (![request isKindOfClass:NSDictionary.class] || ![palette isKindOfClass:NSDictionary.class]) return 3;
    int result = ZenShowCopyToast(window, palette, request);
    if (result) ZenCloseCopyToast(window);
    return result;
  } @catch (NSException *exception) { ZenCloseCopyToast(window); return 4; }
}
API int zen_toast_clear(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  if (!window) return 1;
  ZenCloseCopyToast(window); return 0;
}
API int zen_toast_status(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  return window ? ZenCopyToastStatus(window) : 0;
}
API int zen_toast_geometry(uint64_t handle, double *values, int count) {
  NSWindow *window = FindWindow(handle);
  return window ? ZenCopyToastGeometry(window, values, count) : 1;
}
API int zen_theme_clear(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  if (!window) return 1;
  Clear(window);
  return 0;
}
static int ApplyTheme(uint64_t handle, int index, uint32_t ticket,
                      const ZenDynamicThemeParameters *dynamic, float grain, NSAppearance *appearance,
                      NSString *texture) {
  NSWindow *window = FindWindow(handle);
  if (!window || !ticket) return 1;
  @try {
    NSView *content = window.contentView;
    // Fail closed on different Firefox host layouts, including popup windows.
    if (![NSStringFromClass(content.class) isEqualToString:@"ZenWindowMaterialView"] ||
        ![content.subviews filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:
          ^BOOL(NSView *v, NSDictionary *bindings) {
            return [NSStringFromClass(v.class) isEqualToString:@"ChildView"];
          }]].count || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
        NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) {
      Clear(window); return 2;
    }
    if (!attemptedResources) {
      attemptedResources = YES;
      NSURL *root = [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"zen-native-theme"];
      NSNumber *symlink;
      [root getResourceValue:&symlink forKey:NSURLIsSymbolicLinkKey error:NULL];
      if (!symlink.boolValue) resources = [[ZenThemeResources alloc] initWithURL:root];
    }
    if (!resources || index < 0 || (NSUInteger)index >= resources.fields.count ||
        (dynamic && !resources.dynamicPipeline)) {
      Clear(window); return 3;
    }
    ZenThemeSurface *surface = objc_getAssociatedObject(window, &surfaceKey);
    if (surface && surface.superview != content) { Clear(window); surface = nil; }
    if (!surface) {
      surface = [[ZenThemeSurface alloc] initWithFrame:content.bounds];
      // The imported light translucency uses AppKit's legacy light material.
      // HUDWindow lifts solid-color Spaces even with identical floating-point
      // color layers; keep the material separate from the Space's foreground.
      surface.material = NSVisualEffectMaterialLight;
      surface.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
      surface.blendingMode = NSVisualEffectBlendingModeBehindWindow;
      // Arc's window material follows key/main state: an unfocused window
      // shows AppKit's lighter inactive material through the translucent
      // Space. A fixed active state left unfocused Zen 6-10 levels darker.
      surface.state = NSVisualEffectStateFollowsWindowActiveState;
      surface.emphasized = NO;
      surface.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      surface.renderer = [[ZenThemeView alloc] initWithFrame:surface.bounds resources:resources];
      if (!surface.renderer) return 4;
      surface.renderer.autoresizingMask = surface.autoresizingMask;
      [surface addSubview:surface.renderer];
      [content addSubview:surface positioned:NSWindowBelow relativeTo:content.subviews.firstObject];
      objc_setAssociatedObject(window, &surfaceKey, surface, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    ZenFloatingSidebarSurface *floating = objc_getAssociatedObject(window, &floatingSidebarKey);
    if (floating && floating.transitionState >= 0) [floating cancelTransition];
    BOOL darkMaterial = !dynamic && [resources.materials[index] isEqual:@"dark"];
    surface.material = darkMaterial ? NSVisualEffectMaterialDark : NSVisualEffectMaterialLight;
    surface.appearance = [NSAppearance appearanceNamed:darkMaterial
      ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    // New surfaces begin hidden; a reused surface keeps its last completed
    // drawable visible until Metal presents the next Space atomically.
    if (!surface.renderer.ticket) surface.alphaValue = 0;
    surface.renderer.status = 0;
    surface.renderer.handle = handle;
    surface.renderer.ticket = ticket;
    surface.renderer.index = index;
    surface.renderer.dynamic = dynamic != NULL;
    surface.renderer.dynamicTexture = texture;
    // The main material is intentionally independent of chrome appearance.
    // Floating chrome must follow the currently selected appearance,
    // including new Spaces and edits that have no static resource index.
    surface.renderer.themeAppearance = appearance ?: resources.themeAppearance;
    if (dynamic) {
      surface.renderer.dynamicParameters = *dynamic;
      surface.renderer.dynamicGrain = grain;
    }
    if (dynamic || (NSUInteger)index != resources.littleIndex) {
      [surface.littleShadow removeFromSuperview]; surface.littleShadow = nil;
    }
    [surface.renderer draw];
    return 0;
  } @catch (NSException *exception) { Clear(window); return 5; }
}
API int zen_theme_apply(uint64_t handle, int index, uint32_t ticket) {
  return ApplyTheme(handle, index, ticket, NULL, 0, nil, nil);
}
API int zen_theme_dynamic_version(void) { return 1; }
API int zen_theme_apply_colors(uint64_t handle, uint32_t ticket, const char *json) {
  if (!FindWindow(handle) || !json || strnlen(json, 4097) > 4096) return 1;
  @try {
    NSData *data = [[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding];
    id request = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
    ZenDynamicThemeParameters parameters;
    float grain;
    if (!ZenBuildDynamicTheme(request, &parameters, &grain)) return 2;
    NSAppearance *appearance = [NSAppearance appearanceNamed:[request[@"appearance"] isEqual:@"dark"]
      ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    return ApplyTheme(handle, 0, ticket, &parameters, grain, appearance, request[@"texture"]);
  } @catch (NSException *exception) { return 3; }
}
static ZenThemePaint *ThemePaint(id request) {
  ZenThemePaint *paint = [ZenThemePaint new];
  if ([request isKindOfClass:NSNumber.class]) {
    double index = [request doubleValue];
    if (!isfinite(index) || floor(index) != index || index < 0 || index >= resources.fields.count ||
        (NSUInteger)index == resources.littleIndex) return nil;
    paint.index = (NSUInteger)index;
  } else {
    ZenDynamicThemeParameters parameters;
    float grain;
    if (!ZenBuildDynamicTheme(request, &parameters, &grain)) return nil;
    paint.dynamic = YES;
    paint.parameters = parameters;
    paint.grain = grain;
    paint.texture = request[@"texture"] ?: @"grain";
  }
  return paint;
}
API int zen_theme_blend_version(void) { return 1; }
API int zen_theme_blend_configure(uint64_t handle, const char *json) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  if (!surface || surface.renderer.disposed || surface.alphaValue != 1) return 1;
  @try {
    ZenThemeBlend *blend = nil;
    if (json) {
      if (strnlen(json, 8193) > 8192 ||
          NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return 2;
      NSData *data = [[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding];
      id request = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
      if (![request isKindOfClass:NSArray.class] || [request count] != 2) return 2;
      blend = [ZenThemeBlend new];
      blend.from = ThemePaint(request[0]); blend.to = ThemePaint(request[1]);
      if (!blend.from || !blend.to || [resources.blendPipelines containsObject:NSNull.null]) return 2;
    }
    surface.renderer.blend = blend;
    surface.renderer.needsDisplay = YES;
    ZenFloatingSidebarSurface *floating = objc_getAssociatedObject(window, &floatingSidebarKey);
    floating.renderer.blend = blend;
    floating.renderer.needsDisplay = YES;
    return 0;
  } @catch (NSException *exception) { return 3; }
}
API int zen_theme_blend_progress(uint64_t handle, double progress) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  if (!surface || !surface.renderer.blend || !isfinite(progress) || progress < 0 || progress > 1) return 1;
  surface.renderer.blend.progress = progress;
  surface.renderer.needsDisplay = YES;
  ZenFloatingSidebarSurface *floating = objc_getAssociatedObject(window, &floatingSidebarKey);
  floating.renderer.blend = surface.renderer.blend;
  floating.renderer.needsDisplay = YES;
  return 0;
}
API int zen_theme_activate(uint64_t handle, uint32_t ticket) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  if (!surface || surface.renderer.disposed || surface.renderer.status != 1 ||
      surface.renderer.ticket != ticket || surface.superview != window.contentView) return 1;
  surface.alphaValue = 1;
  return 0;
}
API int zen_theme_status(uint64_t handle, uint32_t ticket) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  if (!surface || surface.renderer.disposed || surface.renderer.ticket != ticket ||
      surface.superview != window.contentView ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency ||
      NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast) return -1;
  return surface.renderer.status;
}
// Read-only diagnostic counter, no logging or timers in the normal path.
API uint64_t zen_theme_frames(uint64_t handle) {
  NSWindow *window = FindWindow(handle);
  ZenThemeSurface *surface = window ? objc_getAssociatedObject(window, &surfaceKey) : nil;
  return surface.renderer.frames;
}
API void zen_theme_shutdown(void) {
  if (![NSThread isMainThread]) return;
  for (NSWindow *window in NSApp.windows) Clear(window);
  resources = nil;
  stopped = YES;
}
