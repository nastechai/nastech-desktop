import icon from "../../assets/iconv2.png";

function NastechLogo({ size = 32 }: { size?: number }): React.JSX.Element {
  return (
    <img
      src={icon}
      width={size}
      height={size}
      className="rounded-xl"
      alt="Nastech"
    />
  );
}

export default NastechLogo;
