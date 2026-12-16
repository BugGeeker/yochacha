using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Yochacha {
    // The tray runs on the in-box .NET Framework, including older Windows 10 builds.
    static class DesktopStyle {
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
        [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int awareness);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point, uint flags);
        [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int kind, out uint x, out uint y);
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int key, ref int value, int size);
        [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
        static extern int SHDefExtractIcon(string path, int index, uint flags, out IntPtr large, IntPtr small, int size);
        [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr handle);

        internal static void EnableDpi() {
            try { if(SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } // Per-monitor V2
            catch(EntryPointNotFoundException) {}
            SetProcessDpiAwareness(2);
        }
        internal static int Dpi() {
            uint x,y;
            return GetDpiForMonitor(MonitorFromPoint(Cursor.Position,2),0,out x,out y)==0 ? (int)x : 96;
        }
        internal static Icon TrayIcon() { return AppIcon(SystemInformation.SmallIconSize.Width); }
        internal static Icon AppIcon(int size) {
            IntPtr handle;
            if(SHDefExtractIcon(Application.ExecutablePath,0,0,out handle,IntPtr.Zero,size)==0
                    && handle!=IntPtr.Zero) {
                try { return (Icon)Icon.FromHandle(handle).Clone(); }
                finally { DestroyIcon(handle); }
            }
            return Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? (Icon)SystemIcons.Application.Clone();
        }
        internal static bool Dark {
            get {
                if(SystemInformation.HighContrast) return false;
                try {
                    return Object.Equals(Registry.GetValue(
                        @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                        "AppsUseLightTheme",1),0);
                } catch(System.Security.SecurityException) { return false; }
                catch(UnauthorizedAccessException) { return false; }
                catch(System.IO.IOException) { return false; }
            }
        }
        internal static void Frame(IntPtr handle, bool dark, bool menu) {
            // Unsupported attributes return E_INVALIDARG on older builds.
            int mode=dark?1:0, corners=menu?3:2;
            DwmSetWindowAttribute(handle,20,ref mode,sizeof(int));
            DwmSetWindowAttribute(handle,33,ref corners,sizeof(int));
        }
        internal static Font UiFont(int pixels) {
            return new Font(SystemFonts.MenuFont.FontFamily,pixels,FontStyle.Regular,GraphicsUnit.Pixel);
        }
    }

    // Keep ToolStrip's keyboard navigation, submenus and accessibility. Supply
    // the surface, glyphs and spacing at the DPI of the invoking monitor.
    sealed class TrayRenderer : ToolStripProfessionalRenderer, IDisposable {
        internal static readonly object LoginStart=new object();
        int dpi;
        bool dark,contrast;
        Font text,symbols,small;
        Color surface,ink,muted,line,hover;
        int Px(int n) { return (n*dpi+48)/96; }
        public void Dispose() {
            if(text!=null) text.Dispose();
            if(small!=null) small.Dispose();
            if(symbols!=null) symbols.Dispose();
        }
        public void Refresh(ContextMenuStrip menu, ToolStripDropDown submenu) {
            int scale=DesktopStyle.Dpi();
            bool night=DesktopStyle.Dark, high=SystemInformation.HighContrast;
            if(scale!=dpi || dark!=night || contrast!=high) {
                dpi=scale; dark=night; contrast=high;
                surface=dark?Color.FromArgb(42,42,42):Color.FromArgb(250,250,250);
                ink=dark?Color.WhiteSmoke:Color.FromArgb(27,27,27);
                muted=dark?Color.Silver:Color.DimGray;
                line=dark?Color.FromArgb(68,68,68):Color.Gainsboro;
                hover=dark?Color.FromArgb(60,60,60):Color.FromArgb(234,234,234);
                var old=text;
                text=DesktopStyle.UiFont(Px(14));
                if(small!=null) small.Dispose();
                small=DesktopStyle.UiFont(Px(12));
                if(symbols!=null) symbols.Dispose();
                symbols=new Font("Segoe Fluent Icons",Px(16),FontStyle.Regular,GraphicsUnit.Pixel);
                if(symbols.Name!="Segoe Fluent Icons") {
                    symbols.Dispose();
                    symbols=new Font("Segoe MDL2 Assets",Px(16),FontStyle.Regular,GraphicsUnit.Pixel);
                }
                foreach(var strip in new ToolStripDropDown[]{menu,submenu}) {
                    strip.Font=text;
                    strip.ImageScalingSize=new Size(Px(18),Px(18));
                    strip.BackColor=contrast?SystemColors.Menu:surface;
                    strip.Renderer=contrast?(ToolStripRenderer)new ToolStripSystemRenderer():this;
                }
                if(old!=null) old.Dispose();
            }
            int limit=Screen.FromPoint(Cursor.Position).WorkingArea.Width-Px(30);
            foreach(var strip in new ToolStripDropDown[]{menu,submenu}) {
                strip.SuspendLayout();
                int width=Px(strip==menu?244:216);
                foreach(ToolStripItem item in strip.Items) {
                    if(item is ToolStripMenuItem)
                        width=Math.Max(width,TextRenderer.MeasureText(item.Text,text).Width+Px(Reserved(item)));
                }
                width=Math.Min(width,limit);
                // WinForms can trim the image margin from the popup's preferred
                // width even when we have explicitly sized its owner-drawn rows.
                strip.MinimumSize=new Size(width+2,0);
                foreach(ToolStripItem item in strip.Items) {
                    item.AutoSize=false;
                    int height=item is ToolStripSeparator?Px(9):Math.Max(Px(36),text.Height+Px(12));
                    if(item.Tag is ServiceUsage) height=Px(27);
                    item.Size=new Size(width,height);
                    item.Margin=Padding.Empty;
                }
                strip.ResumeLayout();
            }
        }
        static int Reserved(ToolStripItem item) {
            var entry=item as ToolStripMenuItem;
            return item.Tag==LoginStart || (entry!=null && entry.HasDropDownItems) ? 76 : 60;
        }
        static int VisibleWidth(ToolStripItem item) {
            var parent=item.GetCurrentParent();
            return parent==null ? item.Width : Math.Min(item.Width,parent.ClientSize.Width-item.Bounds.Left);
        }
        public void OnOpened(object sender, EventArgs args) {
            if(!contrast) DesktopStyle.Frame(((ToolStrip)sender).Handle,dark,true);
        }
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) { e.Graphics.Clear(surface); }
        protected override void OnRenderImageMargin(ToolStripRenderEventArgs e) {}
        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e) {}
        // Draw the submenu indicator inside the same visible row as the label.
        // The framework's arrow rectangle can lie outside the popup at high DPI.
        protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e) {
            if(!(e.Item is ToolStripMenuItem)) base.OnRenderArrow(e);
        }
        void Chevron(Graphics g,int width,int height,Color color) {
            int x=width-Px(20),y=height/2,r=Px(4);
            var state=g.Save();
            g.SmoothingMode=SmoothingMode.AntiAlias;
            using(var pen=new Pen(color,1.5f*dpi/96)) {
                pen.StartCap=pen.EndCap=LineCap.Round;
                pen.LineJoin=LineJoin.Round;
                g.DrawLines(pen,new[]{new Point(x-r/2,y-r),new Point(x+r/2,y),new Point(x-r/2,y+r)});
            }
            g.Restore(state);
        }
        // A window with a play triangle stays visible in both states. The
        // separate check mark at the far edge indicates login startup is on.
        void DrawLoginStart(Graphics g,int width,int height,Color color,bool enabled) {
            var state=g.Save();
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.TranslateTransform(Px(20),height/2);
            g.ScaleTransform(dpi/96f,dpi/96f);
            using(var pen=new Pen(color,1.15f))
            using(var path=new GraphicsPath())
            using(var fill=new SolidBrush(color)) {
                path.AddArc(-7.5f,-6.5f,3,3,180,90);
                path.AddArc(4.5f,-6.5f,3,3,270,90);
                path.AddArc(4.5f,3.5f,3,3,0,90);
                path.AddArc(-7.5f,3.5f,3,3,90,90);
                path.CloseFigure();
                g.DrawPath(pen,path);
                g.DrawLine(pen,-7.5f,-3.5f,7.5f,-3.5f);
                g.FillPolygon(fill,new[]{new PointF(-1.8f,-1.7f),new PointF(3.2f,1.5f),new PointF(-1.8f,4.7f)});
            }
            g.Restore(state);
            if(!enabled) return;
            state=g.Save();
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.TranslateTransform(width-Px(20),height/2);
            g.ScaleTransform(dpi/96f,dpi/96f);
            using(var pen=new Pen(dark?Color.FromArgb(136,204,255):Color.FromArgb(0,103,192),1.8f)) {
                pen.StartCap=pen.EndCap=LineCap.Round;
                pen.LineJoin=LineJoin.Round;
                g.DrawLines(pen,new[]{new Point(-5,0),new Point(-2,3),new Point(5,-4)});
            }
            g.Restore(state);
        }
        void DrawUsage(Graphics g,ServiceUsage usage,int width,int height,TextFormatFlags flags) {
            int middle=width*45/100;
            using(var pen=new Pen(line))
                g.DrawLine(pen,middle,Px(6),middle,height-Px(6));
            foreach(bool cpu in new[]{true,false}) {
                int left=cpu?Px(16):middle+Px(12);
                int right=cpu?middle-Px(12):width-Px(16);
                var bounds=new Rectangle(left,0,Math.Max(1,right-left),height);
                TextRenderer.DrawText(g,cpu?"CPU":"内存",small,bounds,muted,flags);
                bounds.X+=Px(30); bounds.Width=Math.Max(1,bounds.Width-Px(30));
                TextRenderer.DrawText(g,cpu?usage.Cpu:usage.Memory,small,bounds,ink,flags|TextFormatFlags.Right);
            }
        }
        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) {
            using(var pen=new Pen(line)) e.Graphics.DrawRectangle(pen,0,0,e.ToolStrip.Width-1,e.ToolStrip.Height-1);
        }
        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) {
            int y=e.Item.Height/2;
            using(var pen=new Pen(line)) e.Graphics.DrawLine(pen,Px(12),y,e.Item.Width-Px(12),y);
        }
        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
            if(!e.Item.Enabled || (!e.Item.Selected && !e.Item.Pressed)) return;
            int left=Px(5),right=VisibleWidth(e.Item)-left,top=Px(1),bottom=e.Item.Height-top,d=Px(9);
            using(var path=new GraphicsPath())
            using(var brush=new SolidBrush(hover)) {
                path.AddArc(left,top,d,d,180,90); path.AddArc(right-d,top,d,d,270,90);
                path.AddArc(right-d,bottom-d,d,d,0,90); path.AddArc(left,bottom-d,d,d,90,90);
                path.CloseFigure();
                var state=e.Graphics.Save();
                e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
                e.Graphics.FillPath(brush,path);
                e.Graphics.Restore(state);
            }
        }
        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
            var item=e.Item as ToolStripMenuItem;
            if(item==null) { base.OnRenderItemText(e); return; }
            var flags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix;
            var color=item.Enabled?ink:muted;
            int h=item.Height, w=VisibleWidth(item);
            int reserve=Px(Reserved(item));
            if(item.Tag is ServiceUsage) {
                DrawUsage(e.Graphics,(ServiceUsage)item.Tag,w,h,flags);
                return;
            }
            if(item.HasDropDownItems) Chevron(e.Graphics,w,h,color);
            if(item.Tag is Color) {
                if(!String.IsNullOrEmpty(item.AccessibleDescription) && TextRenderer.MeasureText(e.Text,text).Width<=w-Px(124)) {
                    TextRenderer.DrawText(e.Graphics,item.AccessibleDescription,small,
                        new Rectangle(w-Px(78),0,Px(62),h),muted,flags|TextFormatFlags.Right);
                    reserve=Px(124);
                }
                int size=Px(9);
                var state=e.Graphics.Save();
                e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
                using(var brush=new SolidBrush((Color)item.Tag)) e.Graphics.FillEllipse(brush,Px(20)-size/2,(h-size)/2,size,size);
                e.Graphics.Restore(state);
                color=ink;
            } else if(item.Tag==LoginStart) {
                DrawLoginStart(e.Graphics,w,h,color,item.Checked);
            } else {
                string glyph=item.Tag as string;
                if(glyph!=null) TextRenderer.DrawText(e.Graphics,glyph,symbols,
                    new Rectangle(Px(6),0,Px(28),h),color,flags|TextFormatFlags.HorizontalCenter);
            }
            TextRenderer.DrawText(e.Graphics,e.Text,text,new Rectangle(Px(40),0,Math.Max(1,w-reserve),h),
                color,flags|TextFormatFlags.EndEllipsis);
        }
    }
}
