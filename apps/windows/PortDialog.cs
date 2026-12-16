using System;
using System.Drawing;
using System.Globalization;
using System.Windows.Forms;

namespace Yochacha {
    sealed class PortDialog : AppDialog {
        readonly Label range=new Label { Text="1 – 65535", TextAlign=ContentAlignment.MiddleRight };
        readonly Label note=new Label { TextAlign=ContentAlignment.MiddleLeft };
        readonly TextBox number=new TextBox { AccessibleName="访问端口", BorderStyle=BorderStyle.None, TabIndex=0 };
        readonly Panel input=new Panel { TabIndex=0 };
        readonly Button save;
        ushort port;
        internal static int Pick(int original) {
            using(var dialog=new PortDialog(original))
                return dialog.ShowDialog()==DialogResult.OK ? dialog.port : original;
        }
        internal static bool Valid(string value,out ushort port) {
            port=0;
            return value.Length<=5 && UInt16.TryParse(value,NumberStyles.None,CultureInfo.InvariantCulture,out port) && port>0;
        }
        PortDialog(int original):base("修改端口","访问端口",396) {
            range.ForeColor=Muted;
            Controls.AddRange(new Control[]{range,input,note});
            input.Controls.Add(number);
            number.BackColor=Field;
            number.ForeColor=High?SystemColors.WindowText:ForeColor;
            input.Paint+=delegate(object sender,PaintEventArgs e) {
                Color border=!save.Enabled && !High ? note.ForeColor : number.Focused?Accent:Border;
                Surface(e.Graphics,input.ClientSize,Field,border,number.Focused?Px(2):1);
            };
            input.Click+=delegate { number.Focus(); };
            number.GotFocus+=delegate { input.Invalidate(); };
            number.LostFocus+=delegate { input.Invalidate(); };
            save=Action("保存并重启",DialogResult.OK,true);
            Action("取消",DialogResult.Cancel,false);
            number.TextChanged+=delegate {
                save.Enabled=Valid(number.Text,out port);
                note.ForeColor=save.Enabled || High?Muted:(Dark?Color.Salmon:Color.Firebrick);
                note.Text=save.Enabled?"保存后服务将重启，其他设备需使用新端口访问。":"请输入 1 到 65535 之间的整数。";
                input.Invalidate();
            };
            number.Text=original.ToString(CultureInfo.InvariantCulture);
        }
        protected override void OnShown(EventArgs args) {
            base.OnShown(args);
            number.Focus();
            number.SelectAll();
        }
        protected override int Content(int left,int width,int top) {
            Heading.Width=width-Px(105);
            range.SetBounds(left+width-Px(105),Heading.Top,Px(105),Heading.Height);
            int h=Math.Max(Px(38),number.PreferredHeight+Px(14));
            input.SetBounds(left,top,width,h);
            number.SetBounds(Px(11),(h-number.PreferredHeight)/2,width-Px(22),number.PreferredHeight);
            note.SetBounds(left,input.Bottom+Px(9),width,Px(26));
            return note.Bottom;
        }
    }
}
