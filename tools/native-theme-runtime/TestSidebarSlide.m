/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The sidebar's rows (a Gecko popup) and the material behind them must be at
// the same offset in every displayed frame, including while the browser's main
// thread is blocked. Run like TestSidebarContinuity: argv[1] is the library,
// next to a zen-native-theme resource directory.

#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <dlfcn.h>

@interface ZenWindowMaterialView : NSVisualEffectView @end
@implementation ZenWindowMaterialView @end
@interface ChildView : NSView @end
@implementation ChildView @end
@interface PopupWindow : NSWindow @end
@implementation PopupWindow @end

static void Require(BOOL value, const char *message) {
  if (!value) { fprintf(stderr, "%s\n", message); exit(1); }
}
static NSView *Find(NSView *parent, NSString *name) {
  for (NSView *view in parent.subviews)
    if ([NSStringFromClass(view.class) isEqualToString:name]) return view;
  return nil;
}
static void Spin(double seconds) {
  [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static uint64_t handle;
static int (*slide)(uint64_t,uint32_t,uint32_t,int,int,double,double,double,double,double,double);
static int (*slideStatus)(uint64_t,uint32_t,uint32_t);
static const double X = 5, Y = 5, W = 230, H = 590, VW = 800, VH = 600;

// Largest distance between rows and material over the slide, in points.
static double Gap(NSView *surface, CALayer *rows, double visibleX, int *moving) {
  double worst = 0, last = NAN;
  *moving = 0;
  for (int i = 0; i < 60 && slideStatus(handle, 1, 1) == 0; ++i) {
    // Layout, script or paint blocking the main thread between two frames.
    if (i % 5 == 0) usleep(24000);
    Spin(.004);
    const double material = surface.layer.presentationLayer.position.x - visibleX;
    const double controls = [[rows.presentationLayer valueForKeyPath:@"sublayerTransform.translation.x"] doubleValue];
    worst = MAX(worst, fabs(material - controls));
    if (material != last && fabs(material) > 1 && material > -W) ++*moving;
    last = material;
  }
  return worst;
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc != 2) return 2;
    [NSApplication sharedApplication];
    void *library = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
    Require(library != NULL, "load renderer");
    int (*apply)(uint64_t,int,uint32_t) = dlsym(library,"zen_theme_apply");
    int (*activate)(uint64_t,uint32_t) = dlsym(library,"zen_theme_activate");
    int (*themeStatus)(uint64_t,uint32_t) = dlsym(library,"zen_theme_status");
    int (*sidebar)(uint64_t,uint32_t,uint32_t,double,double,double,double,double,double) = dlsym(library,"zen_sidebar_surface_apply");
    int (*status)(uint64_t,uint32_t,uint32_t) = dlsym(library,"zen_sidebar_surface_status");
    int (*clearSurface)(uint64_t) = dlsym(library,"zen_sidebar_surface_clear");
    int (*attach)(uint64_t,int,int,double,double,double,double,double,double) = dlsym(library,"zen_sidebar_controls_attach");
    int (*detach)(uint64_t) = dlsym(library,"zen_sidebar_controls_detach");
    int (*drawn)(uint64_t) = dlsym(library,"zen_sidebar_controls_drawn");
    int (*holdStart)(uint64_t) = dlsym(library,"zen_sidebar_hold_start");
    int (*holdDrawn)(uint64_t) = dlsym(library,"zen_sidebar_hold_drawn");
    int (*holdEnd)(uint64_t) = dlsym(library,"zen_sidebar_hold_end");
    slide = dlsym(library,"zen_sidebar_slide_start");
    slideStatus = dlsym(library,"zen_sidebar_slide_status");
    Require(attach && detach, "controls capability");

    const NSRect rect = NSMakeRect(40,40,VW,VH);
    NSWindow *window = [[NSWindow alloc] initWithContentRect:rect
      styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.ignoresMouseEvents = YES;
    window.level = NSNormalWindowLevel - 1;
    window.contentView = [[ZenWindowMaterialView alloc] initWithFrame:NSMakeRect(0,0,VW,VH)];
    window.contentView.wantsLayer = YES;
    ChildView *chrome = [[ChildView alloc] initWithFrame:window.contentView.bounds];
    [window.contentView addSubview:chrome];
    handle = (uintptr_t)(__bridge void *)window;
    [window orderBack:nil];
    Require(apply(handle,0,1) == 0, "theme");
    for (int i = 0; i < 200 && themeStatus(handle,1) == 0; ++i) Spin(.01);
    Require(activate(handle,1) == 0, "activate theme");

    Require(attach(handle,1,0,X,Y,W,H,VW,VH) != 0, "no popup, nothing to attach");
    PopupWindow *popup = [[PopupWindow alloc]
      initWithContentRect:NSMakeRect(40, 40 + VH - Y - H, X + W, H)
      styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    popup.releasedWhenClosed = NO; popup.opaque = NO; popup.backgroundColor = NSColor.clearColor;
    popup.ignoresMouseEvents = YES;
    popup.contentView.wantsLayer = YES;
    [popup.contentView addSubview:[[ChildView alloc] initWithFrame:popup.contentView.bounds]];
    [window addChildWindow:popup ordered:NSWindowAbove];
    CALayer *rows = popup.contentView.layer;

    Require(attach(handle,1,0,X,Y,W,H,VW,VH) == 0, "attach");
    Require(rows.sublayerTransform.m41 <= -(X + W), "held rows are past the window edge");
    Require(drawn(handle) == 0, "nothing presented since the rows were held");
    CALayer *tile = CALayer.layer;
    tile.contents = [NSImage imageNamed:NSImageNameCaution];
    tile.frame = CGRectMake(20, 30, 40, 50);
    [rows addSublayer:tile];
    Require(drawn(handle) == 1, "a new surface counts as presented");
    Require(sidebar(handle,1,1,X,Y,W,H,VW,VH) == 0, "surface");
    for (int i = 0; i < 200 && status(handle,1,1) == 0; ++i) Spin(.01);
    NSView *surface = Find(chrome, @"ZenFloatingSidebarSurface");
    const double visibleX = surface.layer.position.x;

    int moving = 0;
    Require(slide(handle,1,1,1,0,X,Y,W,H,VW,VH) == 0, "reveal");
    double gap = Gap(surface, rows, visibleX, &moving);
    printf("reveal: rows within %.2f pt of the frame, %d moving samples\n", gap, moving);
    Require(moving >= 3 && gap < .5, "revealed rows left the frame behind them");
    Require(CATransform3DIsIdentity(rows.sublayerTransform), "revealed rows rest in place");

    // Docking: the popup and surface go, their last frame stays in place.
    Require(holdStart(handle) == 0, "hold");
    NSView *hold = Find(chrome, @"ZenSidebarHold");
    CALayer *copy = hold.layer.sublayers.firstObject, *copiedTile = nil;
    for (CALayer *layer in copy.sublayers) if (layer.contents == tile.contents) copiedTile = layer;
    Require(copiedTile != nil, "held rows keep their pixels");
    Require(copy.contentsAreFlipped == rows.contentsAreFlipped, "held rows keep their direction");
    const NSRect was = [popup convertRectToScreen:[rows convertRect:tile.frame toLayer:popup.contentView.superview.layer ?: rows]];
    const NSRect is = [window convertRectToScreen:[copy convertRect:copiedTile.frame
      toLayer:window.contentView.superview.layer ?: window.contentView.layer]];
    printf("hold:   tile at %s, was %s\n", NSStringFromRect(is).UTF8String, NSStringFromRect(was).UTF8String);
    Require(fabs(NSMinX(is) - NSMinX(was)) < .5 && fabs(NSMinY(is) - NSMinY(was)) < .5, "held rows stay in place");
    clearSurface(handle);
    Require(surface.superview == chrome, "clearing the surface leaves the held one");
    Require(holdDrawn(handle) == 0, "the main window drew nothing yet");
    CALayer *docked = CALayer.layer; docked.contents = tile.contents;
    [chrome.layer insertSublayer:docked atIndex:0];
    Require(holdDrawn(handle) == 1, "the main window drew the docked sidebar");
    Require(holdEnd(handle) == 0 && !hold.superview && !surface.superview, "the hold ends completely");
    Require(holdStart(handle) != 0, "nothing floating, nothing to hold");
    [docked removeFromSuperlayer];
    Require(sidebar(handle,1,1,X,Y,W,H,VW,VH) == 0, "surface again");
    for (int i = 0; i < 200 && status(handle,1,1) == 0; ++i) Spin(.01);
    surface = Find(chrome, @"ZenFloatingSidebarSurface");
    Require(attach(handle,1,0,X,Y,W,H,VW,VH) == 0 && slide(handle,1,1,1,0,X,Y,W,H,VW,VH) == 0, "reveal again");
    Gap(surface, rows, visibleX, &moving);

    Require(slide(handle,1,1,0,0,X,Y,W,H,VW,VH) == 0, "hide");
    Spin(.04);
    // Reverse part-way: both continue from where they are displayed.
    const double before = surface.layer.presentationLayer.position.x;
    Require(slide(handle,1,1,1,0,X,Y,W,H,VW,VH) == 0, "reverse");
    [CATransaction flush];
    const double after = surface.layer.presentationLayer.position.x;
    Require(before < visibleX - 1 && fabs(after - before) < 40, "reversal starts where it was displayed");
    gap = Gap(surface, rows, visibleX, &moving);
    Require(gap < .5, "reversed rows left the frame behind them");

    Require(slide(handle,1,1,0,0,X,Y,W,H,VW,VH) == 0, "hide again");
    gap = Gap(surface, rows, visibleX, &moving);
    printf("hide:   rows within %.2f pt of the frame, %d moving samples\n", gap, moving);
    Require(moving >= 3 && gap < .5, "hidden rows left the frame behind them");
    clearSurface(handle);
    Require(rows.sublayerTransform.m41 <= -(X + W), "parked rows stay past the edge without the surface");
    Require(detach(handle) == 0 && CATransform3DIsIdentity(rows.sublayerTransform), "detached rows return in place");
    Require(slide(handle,1,1,1,0,X,Y,W,H,VW,VH) != 0, "a cleared surface cannot slide");
    [popup orderOut:nil]; [window orderOut:nil];
    puts("sidebar slide ok");
  }
  return 0;
}
