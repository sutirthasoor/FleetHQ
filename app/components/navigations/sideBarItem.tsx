"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useMemo } from "react";

interface SidebarSubItem {
  subItemName: string;
  route?: string;
}

interface SidebarItemProps {
  itemName: string;
  route: string;
  itemIcon: React.ReactNode;
  subItems?: SidebarSubItem[];
  isCollapsed?: boolean;
}

export default function SidebarItem({ ...props }: SidebarItemProps) {
  const pathname = usePathname();
  const hasChildren = (props.subItems?.length || 0) > 0;

  const isAnyChildActive = useMemo(
    () => (props.subItems || []).some((s) => s.route && pathname === s.route),
    [pathname, props.subItems]
  );

  const isActive =
    !hasChildren &&
    (pathname === props.route ||
      (props.route !== "/" && pathname.startsWith(props.route)));

  const [open, setOpen] = useState(isActive || isAnyChildActive);

  return (
    <li className="mx-3">
      {/* Main Item */}
      <div
        onClick={() => (hasChildren ? setOpen((v) => !v) : undefined)}
        className={`rounded-lg p-1 h-10 flex items-center justify-between cursor-pointer transition-all duration-200 ${
          isActive
            ? "bg-[#312e81] text-white shadow-md"
            : "hover:bg-[#312e81] hover:text-white"
        }`}
      >
        {hasChildren ? (
          <div className="flex-1 flex items-center gap-2">
            <div
              className={`p-1.5 rounded-lg flex items-center justify-center ${
                props.isCollapsed ? "mx-auto" : ""
              }`}
            >
              {props.itemIcon}
            </div>
            {!props.isCollapsed && <span className="text-sm">{props.itemName}</span>}
          </div>
        ) : (
          <Link href={props.route} className="flex-1">
            <div
              className={`flex items-center gap-2 ${
                props.isCollapsed ? "justify-center" : "justify-start"
              }`}
            >
              <div
                className={`p-1.5 rounded-lg flex items-center justify-center ${
                  props.isCollapsed ? "mx-auto" : ""
                }`}
              >
                {props.itemIcon}
              </div>
              {!props.isCollapsed && <span className="text-sm">{props.itemName}</span>}
            </div>
          </Link>
        )}

        {hasChildren && !props.isCollapsed && (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className={`size-4 mx-2 transition-transform duration-300 ${
              open ? "rotate-180" : ""
            }`}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="m19.5 8.25-7.5 7.5-7.5-7.5"
            />
          </svg>
        )}
      </div>

      {/* Dropdown Children */}
      {hasChildren && !props.isCollapsed && (
        <ul
          className={`overflow-hidden transition-all duration-300 ease-in-out text-xs text-black/70 ${
            open ? "max-h-40 opacity-100" : "max-h-0 opacity-0"
          }`}
        >
          {(props.subItems || []).map((subItem, index) => {
            const subActive = subItem.route
              ? pathname === subItem.route
              : false;
            return (
              <li
                key={index}
                className="flex-1 flex items-center gap-2 border-l-[2px] border-black/30 ml-6"
              >
                {subItem.route ? (
                  <Link
                    href={subItem.route}
                    className={`flex items-center gap-2 pl-4 ml-5 my-0.5 hover:bg-[#312e81] hover:text-white transition-colors rounded-lg w-full py-1.5 ${
                      subActive ? "bg-[#312e81] text-white" : ""
                    }`}
                  >
                    <span>{subItem.subItemName}</span>
                  </Link>
                ) : (
                  <span className="text-black/70">{subItem.subItemName}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}