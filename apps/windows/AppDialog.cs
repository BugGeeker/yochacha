using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace Yochacha {
    // Share typography, an action bar and physical-pixel layout across tray dialogs.
    class AppDialog : Form {
        protected readonly bool High=SystemInformation.HighContrast, Dark=DesktopStyle.Dark;
        protected readonly Color Muted,Accent,Border,Field;
        protected readonly Label Heading=new Label { TextAlign=ContentAlignment.MiddleLeft, UseMnemonic=false };
        readonly Panel footer=new Panel();
        readonly List<ActionButton> actions=new List<ActionButton>();
        readonly int logicalWidth;
        readonly Button close;
        Icon titleImage;
        Font body,headingFont;
        int dpi;
        protected int Px(int n) { return (n*dpi+48)/96; }

        protected AppDialog(string caption,string heading,int width) {
            Text="私匣 · "+caption;
            logicalWidth=width;
            FormBorderStyle=High?FormBorderStyle.FixedDialog:FormBorderStyle.None;
            AutoScaleMode=AutoScaleMode.None;
            StartPosition=FormStartPosition.Manual;
            MinimizeBox=MaximizeBox=false;
            Muted=High?SystemColors.ControlText:Dark?Color.Silver:Color.FromArgb(91,91,91);
            Accent=High?SystemColors.Highlight:Dark?Color.FromArgb(136,204,255):Color.FromArgb(0,103,192);
            Border=High?SystemColors.WindowText:Dark?Color.FromArgb(82,82,82):Color.FromArgb(208,208,208);
            Field=High?SystemColors.Window:Dark?Color.FromArgb(52,52,52):Color.White;
            if(!High) {
                DoubleBuffered=true;
                BackColor=Dark?Color.FromArgb(40,40,40):Color.White;
                ForeColor=Dark?Color.WhiteSmoke:Color.FromArgb(27,27,27);
                footer.BackColor=Dark?Color.FromArgb(32,32,32):Color.FromArgb(246,246,246);
                close=new Button { AccessibleName="关闭", TabStop=false, FlatStyle=FlatStyle.Flat,
                    BackColor=footer.BackColor, DialogResult=DialogResult.Cancel };
                close.FlatAppearance.BorderSize=0;
                close.FlatAppearance.MouseOverBackColor=Color.FromArgb(196,43,28);
                close.FlatAppearance.MouseDownBackColor=Color.FromArgb(166,36,23);
                close.Paint+=DrawClose;
                Controls.Add(close);
                footer.Paint+=delegate(object sender,PaintEventArgs e) {
                    using(var pen=new Pen(Dark?Color.FromArgb(60,60,60):Color.FromArgb(231,231,231)))
                        e.Graphics.DrawLine(pen,0,0,footer.Width,0);
                };
            }
            Heading.Text=heading;
            footer.TabIndex=5;
            Controls.AddRange(new Control[]{Heading,footer});
        }
        protected Button Action(string text,DialogResult result,bool primary) {
            var button=new ActionButton(this,primary) { Text=text, DialogResult=result, TabIndex=actions.Count };
            footer.Controls.Add(button);
            actions.Add(button);
            if(primary) AcceptButton=button;
            if(result==DialogResult.Cancel) CancelButton=button;
            return button;
        }
        protected override void OnLoad(EventArgs args) {
            base.OnLoad(args);
            LayoutAt(DesktopStyle.Dpi());
            var work=Screen.FromPoint(Cursor.Position).WorkingArea;
            Location=new Point(work.Left+(work.Width-Width)/2,work.Top+Math.Max(0,(work.Height-Height)/2));
            DesktopStyle.Frame(Handle,Dark,false);
        }
        protected virtual int Content(int left,int width,int top) { return top; }
        void LayoutAt(int scale) {
            if(scale==dpi || scale<96) return;
            dpi=scale;
            SuspendLayout();
            var oldBody=body; var oldHeading=headingFont;
            Font=body=DesktopStyle.UiFont(Px(14));
            Heading.Font=headingFont=new Font(body.FontFamily,Px(16),FontStyle.Bold,GraphicsUnit.Pixel);
            if(oldBody!=null) { oldBody.Dispose(); oldHeading.Dispose(); }
            int width=Px(logicalWidth),pad=Px(22),bar=High?0:Px(46);
            var oldImage=titleImage;
            Icon=titleImage=DesktopStyle.AppIcon(Px(22));
            if(oldImage!=null) oldImage.Dispose();
            if(!High) close.SetBounds(width-Px(48)-1,1,Px(48),bar-2);
            Heading.SetBounds(pad,bar+Px(17),width-pad*2,Px(26));
            int bottom=Content(pad,width-pad*2,bar+Px(53))+Px(20);
            ClientSize=new Size(width,bottom+Px(65));
            footer.SetBounds(1,bottom,width-2,Px(65)-1);
            int right=width-pad;
            for(int i=actions.Count-1;i>=0;i--) {
                var button=actions[i];
                int size=Math.Max(Px(84),TextRenderer.MeasureText(button.Text,body).Width+Px(28));
                button.SetBounds(right-size,Px(15),size,Px(35));
                right-=size+Px(9);
            }
            ResumeLayout();
            Invalidate(true);
        }
        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            if(High || dpi==0 || titleImage==null) return;
            var g=e.Graphics;
            int bar=Px(46),size=Px(22);
            using(var brush=new SolidBrush(footer.BackColor)) g.FillRectangle(brush,0,0,Width,bar);
            g.DrawIcon(titleImage,new Rectangle(Px(18),(bar-size)/2,size,size));
            TextRenderer.DrawText(g,Text,headingFont,new Rectangle(Px(50),0,Width-Px(106),bar),
                ForeColor,TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine|
                TextFormatFlags.NoPadding|TextFormatFlags.EndEllipsis);
            using(var pen=new Pen(Border)) {
                g.DrawLine(pen,0,bar-1,Width-1,bar-1);
                g.DrawRectangle(pen,0,0,Width-1,Height-1);
            }
        }
        void DrawClose(object sender,PaintEventArgs e) {
            int x=close.Width/2,y=close.Height/2,r=Px(6);
            bool hover=close.ClientRectangle.Contains(close.PointToClient(Cursor.Position));
            e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
            using(var pen=new Pen(hover?Color.White:ForeColor,1.5f*dpi/96)) {
                e.Graphics.DrawLine(pen,x-r,y-r,x+r,y+r);
                e.Graphics.DrawLine(pen,x+r,y-r,x-r,y+r);
            }
        }
        protected override bool ProcessCmdKey(ref Message message,Keys key) {
            if(!High && key==(Keys.Alt|Keys.F4)) { DialogResult=DialogResult.Cancel; return true; }
            return base.ProcessCmdKey(ref message,key);
        }
        protected override void WndProc(ref Message message) {
            base.WndProc(ref message);
            // Let Windows handle dragging, including monitors with negative coordinates.
            if(!High && dpi>0 && message.Msg==0x0084 && message.Result==new IntPtr(1)) {
                int packed=(int)message.LParam.ToInt64();
                Point point=PointToClient(new Point((short)packed,(short)(packed>>16)));
                if(point.Y>=0 && point.Y<Px(46) && !close.Bounds.Contains(point))
                    message.Result=new IntPtr(2); // HTCAPTION
            }
            if(dpi>0 && message.Msg==0x02E0) LayoutAt((int)(message.WParam.ToInt64()&0xffff));
        }
        protected override void Dispose(bool disposing) {
            base.Dispose(disposing);
            if(disposing && titleImage!=null) { titleImage.Dispose(); titleImage=null; }
            if(disposing && body!=null) { body.Dispose(); headingFont.Dispose(); body=headingFont=null; }
        }
        protected void Surface(Graphics g,Size size,Color fill,Color stroke,int weight) {
            float edge=weight/2f,d=Px(9),w=size.Width-edge-1,h=size.Height-edge-1;
            using(var path=new GraphicsPath())
            using(var brush=new SolidBrush(fill))
            using(var pen=new Pen(stroke,weight)) {
                path.AddArc(edge,edge,d,d,180,90); path.AddArc(w-d,edge,d,d,270,90);
                path.AddArc(w-d,h-d,d,d,0,90); path.AddArc(edge,h-d,d,d,90,90);
                path.CloseFigure();
                var state=g.Save();
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.FillPath(brush,path);
                g.DrawPath(pen,path);
                g.Restore(state);
            }
        }

        sealed class ActionButton : Button {
            readonly AppDialog dialog;
            readonly bool primary;
            internal ActionButton(AppDialog owner,bool accent) {
                dialog=owner; primary=accent;
                if(!owner.High) {
                    FlatStyle=FlatStyle.Flat;
                    FlatAppearance.BorderSize=0;
                    DoubleBuffered=true;
                }
            }
            protected override void OnPaint(PaintEventArgs e) {
                if(dialog.High) { base.OnPaint(e); return; }
                Color fill=primary?dialog.Accent:dialog.Field;
                Color ink=primary?(dialog.Dark?Color.Black:Color.White):dialog.ForeColor;
                if(!Enabled) {
                    fill=dialog.Dark?Color.FromArgb(63,63,63):Color.FromArgb(227,227,227);
                    ink=dialog.Muted;
                } else if(ClientRectangle.Contains(PointToClient(Cursor.Position))) {
                    bool pressed=MouseButtons==MouseButtons.Left;
                    fill=dialog.Dark ? ControlPaint.Light(fill,pressed?.28f:.12f) : ControlPaint.Dark(fill,pressed?.18f:.06f);
                }
                e.Graphics.Clear(Parent.BackColor);
                dialog.Surface(e.Graphics,ClientSize,fill,primary?fill:dialog.Border,1);
                TextRenderer.DrawText(e.Graphics,Text,Font,ClientRectangle,ink,
                    TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine);
                if(Focused && ShowFocusCues)
                    ControlPaint.DrawFocusRectangle(e.Graphics,Rectangle.Inflate(ClientRectangle,-dialog.Px(4),-dialog.Px(4)),ink,fill);
            }
        }
    }

    sealed class ChoiceDialog : AppDialog {
        readonly Label message=new Label { UseMnemonic=false };
        readonly Button initial;
        internal static ChoiceDialog ExitPrompt(bool running) {
            return new ChoiceDialog("退出私匣","确定要退出私匣吗？",
                running ? "退出后图库服务将停止，所有设备都会断开连接。重新打开私匣即可恢复访问。"
                        : "图库服务已停止。退出后，私匣将从系统托盘移除。",
                "退出私匣",null,true);
        }
        internal static DialogResult Ask(string caption,string heading,string detail,string confirm,string other=null,bool safeCancel=false) {
            using(var dialog=new ChoiceDialog(caption,heading,detail,confirm,other,safeCancel))
                return dialog.ShowDialog();
        }
        ChoiceDialog(string caption,string heading,string detail,string confirm,string other,bool safeCancel)
                :base(caption,heading,460) {
            message.Text=detail;
            message.ForeColor=Muted;
            Controls.Add(message);
            var yes=Action(confirm,DialogResult.Yes,!safeCancel);
            if(other!=null) Action(other,DialogResult.No,false);
            var cancel=Action("取消",DialogResult.Cancel,safeCancel);
            initial=safeCancel?cancel:yes;
        }
        protected override void OnShown(EventArgs args) { base.OnShown(args); initial.Focus(); }
        protected override int Content(int left,int width,int top) {
            int h=TextRenderer.MeasureText(message.Text,Font,new Size(width,Int32.MaxValue),
                TextFormatFlags.WordBreak|TextFormatFlags.NoPrefix|TextFormatFlags.TextBoxControl).Height;
            message.SetBounds(left,top,width,h+Px(5));
            return message.Bottom;
        }
    }
}
